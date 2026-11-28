"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { ScheduleExportMenu } from "./ScheduleExportMenu";

type Team = { id: string; name: string; slug: string; active: boolean; sort_order: number };
type Role = { id: string; name: string; category: string; sort_order: number; active: boolean };
type Member = {
  membershipId: string;
  personId: string;
  fullName: string;
  email: string | null;
  active: boolean;
};
type Assignment = {
  id: string;
  role_id: string;
  person_id: string | null;
  service_date: string;
  status: string;
};
type Blackout = {
  id: string;
  person_id: string;
  starts_on: string;
  ends_on: string;
  reason: string | null;
};

const CATEGORIES = [
  { value: "general", label: "General (plain rotation)" },
  { value: "opening", label: "Opening" },
  { value: "closing", label: "Closing" },
  { value: "speaking", label: "Speaking" },
  { value: "reserve", label: "Reserve (backup speaker)" },
];

const prettyDate = (iso: string) =>
  new Date(iso + "T00:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });

const cardDate = (iso: string) =>
  new Date(iso + "T00:00:00").toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

type BreezeSummary = {
  import: number;
  link: number;
  update: number;
  deactivate: number;
  reactivate: number;
  conflicts: number;
  unlinked: number;
};

/** One Breeze directory hit from the roster typeahead, pre-joined to the app. */
type BreezeMatch = {
  breezeId: string;
  name: string;
  email: string | null;
  /** Existing app person to reuse (matched by Breeze link, then email). */
  appPersonId: string | null;
  /** True when picking this match should write breeze_person_id. */
  needsLink: boolean;
};

export function ScheduleAdmin({
  teams,
  breezeConfigured,
}: {
  teams: Team[];
  breezeConfigured: boolean;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [teamId, setTeamId] = useState(teams[0]?.id ?? "");
  const [roles, setRoles] = useState<Role[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [caps, setCaps] = useState<Set<string>>(new Set());
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [blackouts, setBlackouts] = useState<Blackout[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Breeze directory sync
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncPreview, setSyncPreview] = useState<BreezeSummary | null>(null);

  // form state
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  // Breeze typeahead on the add-member form
  const [breezeMatches, setBreezeMatches] = useState<BreezeMatch[]>([]);
  const [breezeLink, setBreezeLink] = useState<BreezeMatch | null>(null);
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleCategory, setNewRoleCategory] = useState("general");
  const [weeks, setWeeks] = useState(12);
  const [startDate, setStartDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );

  const load = useCallback(async () => {
    if (!teamId) return;
    setError(null);
    const today = new Date().toISOString().slice(0, 10);
    const [rolesRes, membersRes, assignRes] = await Promise.all([
      supabase
        .from("schedule_roles")
        .select("id, name, category, sort_order, active")
        .eq("team_id", teamId)
        .order("sort_order"),
      supabase
        .from("team_members")
        .select("id, person_id, people(id, full_name, email, active)")
        .eq("team_id", teamId),
      supabase
        .from("assignments")
        .select("id, role_id, person_id, service_date, status")
        .eq("team_id", teamId)
        .gte("service_date", today)
        .order("service_date"),
    ]);
    if (rolesRes.error || membersRes.error || assignRes.error) {
      setError(
        (rolesRes.error ?? membersRes.error ?? assignRes.error)!.message
      );
      return;
    }
    const roleRows = (rolesRes.data ?? []) as Role[];
    setRoles(roleRows);

    // Role capabilities for this team's roles ("who can do what").
    const roleIds = roleRows.map((r) => r.id);
    if (roleIds.length > 0) {
      const { data: capRows } = await supabase
        .from("person_roles")
        .select("person_id, role_id")
        .in("role_id", roleIds);
      setCaps(
        new Set(
          (capRows ?? []).map(
            (c) => `${c.person_id as string}::${c.role_id as string}`
          )
        )
      );
    } else {
      setCaps(new Set());
    }

    const mem = (membersRes.data ?? []).map((m) => {
      const p = m.people as unknown as {
        id: string;
        full_name: string;
        email: string | null;
        active: boolean;
      };
      return {
        membershipId: m.id as string,
        personId: p.id,
        fullName: p.full_name,
        email: p.email,
        active: p.active,
      };
    });
    mem.sort((a, b) => a.fullName.localeCompare(b.fullName));
    setMembers(mem);
    setAssignments((assignRes.data ?? []) as Assignment[]);

    const personIds = mem.map((m) => m.personId);
    if (personIds.length > 0) {
      const { data: bo } = await supabase
        .from("blackout_dates")
        .select("id, person_id, starts_on, ends_on, reason")
        .in("person_id", personIds)
        .gte("ends_on", today)
        .order("starts_on");
      setBlackouts((bo ?? []) as Blackout[]);
    } else {
      setBlackouts([]);
    }
  }, [supabase, teamId]);

  useEffect(() => {
    void load();
  }, [load]);

  function flash(msg: string) {
    setNotice(msg);
    setTimeout(() => setNotice(null), 6000);
  }

  /* ---------------- roster ---------------- */

  // Breeze typeahead: as the admin types a name, offer matching Breeze people
  // to link against instead of creating an unlinked row. Best-effort — a
  // Breeze hiccup just means no suggestions.
  useEffect(() => {
    if (!breezeConfigured) return;
    const q = newName.trim();
    if (breezeLink || q.length < 2) {
      setBreezeMatches([]);
      return;
    }
    const controller = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/schedule/breeze/people/search?q=${encodeURIComponent(q)}`,
          { signal: controller.signal }
        );
        const data = await res.json();
        if (res.ok) setBreezeMatches((data.matches ?? []) as BreezeMatch[]);
      } catch {
        /* typeahead only */
      }
    }, 350);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [newName, breezeLink, breezeConfigured]);

  function pickBreezeMatch(m: BreezeMatch) {
    setBreezeLink(m);
    setNewName(m.name);
    if (m.email) setNewEmail(m.email);
    setBreezeMatches([]);
  }

  async function addMember(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const name = newName.trim();
    if (!name) return;
    const email = newEmail.trim().toLowerCase() || null;
    setBusy(true);
    try {
      let personId: string | null = null;
      if (breezeLink) {
        // Linked add: reuse the app person Breeze already maps to, writing the
        // Breeze id where it's missing; otherwise create a pre-linked row.
        personId = breezeLink.appPersonId;
        if (personId && breezeLink.needsLink) {
          const { error } = await supabase
            .from("people")
            .update({ breeze_person_id: breezeLink.breezeId })
            .eq("id", personId);
          if (error) throw error;
        }
        if (!personId) {
          const { data, error } = await supabase
            .from("people")
            .insert({ full_name: name, email, breeze_person_id: breezeLink.breezeId })
            .select("id")
            .single();
          if (error) throw error;
          personId = data.id;
        }
      }
      // Reuse an existing person (matched by email, then name) or create one.
      if (!personId && email) {
        const { data } = await supabase
          .from("people")
          .select("id")
          .ilike("email", email)
          .maybeSingle();
        personId = data?.id ?? null;
      }
      if (!personId) {
        const { data } = await supabase
          .from("people")
          .select("id")
          .eq("full_name", name)
          .maybeSingle();
        personId = data?.id ?? null;
        if (personId && email) {
          await supabase.from("people").update({ email }).eq("id", personId);
        }
      }
      if (!personId) {
        const { data, error } = await supabase
          .from("people")
          .insert({ full_name: name, email })
          .select("id")
          .single();
        if (error) throw error;
        personId = data.id;
      }
      const { error: linkErr } = await supabase
        .from("team_members")
        .insert({ team_id: teamId, person_id: personId });
      if (linkErr && !linkErr.message.includes("duplicate")) throw linkErr;
      setNewName("");
      setNewEmail("");
      setBreezeLink(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function updateEmail(m: Member) {
    const email = prompt(`Email for ${m.fullName}:`, m.email ?? "");
    if (email === null) return;
    const { error } = await supabase
      .from("people")
      .update({ email: email.trim().toLowerCase() || null })
      .eq("id", m.personId);
    if (error) setError(error.message);
    else await load();
  }

  async function toggleActive(m: Member) {
    const { error } = await supabase
      .from("people")
      .update({ active: !m.active })
      .eq("id", m.personId);
    if (error) setError(error.message);
    else await load();
  }

  async function removeMember(m: Member) {
    if (!confirm(`Remove ${m.fullName} from this team? Existing assignments stay.`))
      return;
    const { error } = await supabase
      .from("team_members")
      .delete()
      .eq("id", m.membershipId);
    if (error) setError(error.message);
    else await load();
  }

  async function toggleCapability(personId: string, roleId: string, has: boolean) {
    const key = `${personId}::${roleId}`;
    if (has) {
      const { error } = await supabase
        .from("person_roles")
        .delete()
        .eq("person_id", personId)
        .eq("role_id", roleId);
      if (error) {
        setError(error.message);
        return;
      }
      setCaps((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    } else {
      const { error } = await supabase
        .from("person_roles")
        .insert({ person_id: personId, role_id: roleId });
      if (error) {
        setError(error.message);
        return;
      }
      setCaps((prev) => new Set(prev).add(key));
    }
  }

  /* ---------------- breeze directory sync ---------------- */

  // Step 1 — the confirmed "pull": one read-only call to Breeze that returns a
  // dry-run diff. Writes nothing.
  async function breezePreview() {
    setSyncBusy(true);
    setSyncError(null);
    setSyncPreview(null);
    try {
      const res = await fetch("/api/schedule/breeze/preview", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Preview failed.");
      setSyncPreview(data.summary as BreezeSummary);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
    }
  }

  // Step 2 — the confirmed "push": recomputes against fresh Breeze data and
  // writes people (import / link / update / deactivate).
  async function breezeApply() {
    if (!syncPreview) return;
    const s = syncPreview;
    if (
      !confirm(
        `Apply Breeze directory import?\n\n` +
          `• Import ${s.import} new\n` +
          `• Link ${s.link} by email\n` +
          `• Refresh ${s.update} changed\n` +
          `• Reactivate ${s.reactivate} back in Breeze\n` +
          `• Flag inactive ${s.deactivate} no longer in Breeze\n\n` +
          `Left untouched: ${s.conflicts} email conflict(s), ${s.unlinked} hand-added.`
      )
    )
      return;
    setSyncBusy(true);
    setSyncError(null);
    try {
      const res = await fetch("/api/schedule/breeze/apply", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Apply failed.");
      const a = data.applied;
      flash(
        `Imported ${a.imported}, linked ${a.linked}, refreshed ${a.updated}, reactivated ${a.reactivated}, deactivated ${a.deactivated}.`
      );
      setSyncPreview(null);
      await load();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
    }
  }

  /* ---------------- roles ---------------- */

  async function addRole(e: React.FormEvent) {
    e.preventDefault();
    const name = newRoleName.trim();
    if (!name) return;
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "");
    const { error } = await supabase.from("schedule_roles").insert({
      team_id: teamId,
      slug,
      name,
      category: newRoleCategory,
      sort_order: (roles[roles.length - 1]?.sort_order ?? 0) + 1,
    });
    if (error) setError(error.message);
    else {
      setNewRoleName("");
      await load();
    }
  }

  async function removeRole(r: Role) {
    if (!confirm(`Delete the "${r.name}" role and its assignments?`)) return;
    const { error } = await supabase
      .from("schedule_roles")
      .delete()
      .eq("id", r.id);
    if (error) setError(error.message);
    else await load();
  }

  /* ---------------- generate / notify ---------------- */

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/schedule/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ teamId, startDate, weeks }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Generation failed.");
      flash(
        `Generated ${data.created} assignments across ${data.weeks} Sundays` +
          (data.unfilled > 0
            ? ` — ${data.unfilled} slot(s) had nobody available.`
            : ".")
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function notify(kind: "reminder" | "availability_poll") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/schedule/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ teamId, kind, weeks: 2 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Notify failed.");
      flash(
        data.emailConfigured
          ? `Sent ${data.sent} email(s); ${data.errors} error(s); ${data.noEmail} member(s) have no email on file.`
          : `Email isn't configured yet (waiting on the Resend DNS setup) — ${data.skipped} send(s) were prepped and logged, ${data.noEmail} member(s) have no email on file.`
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function clearSchedule() {
    const teamName = teams.find((t) => t.id === teamId)?.name ?? "this team";
    if (
      !confirm(
        `Clear the schedule for ${teamName}?\n\nThis deletes all ${assignments.length} upcoming assignment(s) from today forward. Past Sundays are kept for rotation history.`
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const { error } = await supabase
        .from("assignments")
        .delete()
        .eq("team_id", teamId)
        .gte("service_date", today);
      if (error) throw error;
      flash(`Cleared the upcoming schedule for ${teamName}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function reassign(a: Assignment, personId: string) {
    const { error } = await supabase
      .from("assignments")
      .update({ person_id: personId || null, status: "scheduled" })
      .eq("id", a.id);
    if (error) setError(error.message);
    else
      setAssignments((list) =>
        list.map((x) =>
          x.id === a.id
            ? { ...x, person_id: personId || null, status: "scheduled" }
            : x
        )
      );
  }

  /* ---------------- render ---------------- */

  const dates = [...new Set(assignments.map((a) => a.service_date))].sort();
  const activeRoles = roles.filter((r) => r.active);
  const currentTeam = teams.find((t) => t.id === teamId);

  /** Person picker for one assignment cell — shared by table and mobile cards. */
  const assignmentSelect = (a: Assignment) => (
    <select
      value={a.person_id ?? ""}
      onChange={(e) => void reassign(a, e.target.value)}
      className={`input py-1.5 ${
        !a.person_id
          ? "border-brand-danger/40 bg-brand-danger/10"
          : a.status === "declined"
            ? "border-brand-danger/40"
            : ""
      }`}
    >
      <option value="">— unassigned —</option>
      {members
        .filter((m) => m.active || m.personId === a.person_id)
        .map((m) => (
          <option key={m.personId} value={m.personId}>
            {m.fullName}
            {a.person_id === m.personId && a.status === "confirmed" ? " ✓" : ""}
            {a.person_id === m.personId && a.status === "declined"
              ? " ✗ declined"
              : ""}
          </option>
        ))}
    </select>
  );

  return (
    <div className="space-y-8">
      {/* team tabs */}
      <div className="flex flex-wrap gap-2">
        {teams.map((t) => (
          <button
            key={t.id}
            onClick={() => setTeamId(t.id)}
            className={t.id === teamId ? "btn-teal" : "btn-secondary"}
          >
            {t.name}
            {!t.active && " (inactive)"}
          </button>
        ))}
      </div>

      {notice && (
        <p className="rounded-xl bg-brand-success/10 px-4 py-3 font-sans text-sm text-brand-success">
          {notice}
        </p>
      )}
      {error && (
        <p className="rounded-xl bg-brand-danger/10 px-4 py-3 font-sans text-sm text-brand-danger">
          {error}
        </p>
      )}
      {currentTeam && !currentTeam.active && (
        <p className="rounded-xl bg-brand-surface px-4 py-3 font-sans text-sm text-brand-muted">
          This team is inactive (hidden from the schedule page). You can still
          set up its roster and roles here.
        </p>
      )}

      {/* breeze directory sync (whole directory, not per-team) */}
      <section className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="section-title mb-1">Breeze directory</h2>
            <p className="prose-body text-sm">
              Read-only import of everyone in Breeze into the people directory.
              Team membership and role capabilities stay here in the app — this
              only keeps names and emails in sync and never writes back to
              Breeze.
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              onClick={() => void breezePreview()}
              disabled={!breezeConfigured || syncBusy}
              className="btn-secondary"
            >
              {syncBusy ? "Working…" : "Preview sync"}
            </button>
            {syncPreview && (
              <button
                onClick={() => void breezeApply()}
                disabled={syncBusy}
                className="btn-primary"
              >
                Apply
              </button>
            )}
          </div>
        </div>

        {!breezeConfigured && (
          <p className="mt-3 rounded-xl bg-brand-surface px-4 py-3 font-sans text-sm text-brand-muted">
            Breeze isn&apos;t configured yet. Set <code>BREEZE_SUBDOMAIN</code>{" "}
            and <code>BREEZE_API_KEY</code> to enable the sync.
          </p>
        )}
        {syncError && (
          <p className="mt-3 rounded-xl bg-brand-danger/10 px-4 py-3 font-sans text-sm text-brand-danger">
            {syncError}
          </p>
        )}
        {syncPreview && (
          <div className="mt-4">
            <p className="mb-2 font-sans text-xs font-semibold text-brand-muted">
              Preview — nothing has been written yet. Review, then Apply.
            </p>
            <ul className="flex flex-wrap gap-2">
              <li className="chip">
                Import <strong className="text-brand-text">{syncPreview.import}</strong> new
              </li>
              <li className="chip">
                Link <strong className="text-brand-text">{syncPreview.link}</strong> by email
              </li>
              <li className="chip">
                Refresh <strong className="text-brand-text">{syncPreview.update}</strong> changed
              </li>
              <li className="chip">
                Reactivate{" "}
                <strong className="text-brand-text">{syncPreview.reactivate}</strong> returning
              </li>
              <li className="chip">
                Deactivate{" "}
                <strong className="text-brand-text">{syncPreview.deactivate}</strong> stale
              </li>
              {syncPreview.conflicts > 0 && (
                <li className="chip">
                  <span className="text-brand-muted">
                    {syncPreview.conflicts} email conflict(s) — skipped
                  </span>
                </li>
              )}
              {syncPreview.unlinked > 0 && (
                <li className="chip">
                  <span className="text-brand-muted">
                    {syncPreview.unlinked} hand-added — untouched
                  </span>
                </li>
              )}
            </ul>
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* roster */}
        <section className="card p-5">
          <h2 className="section-title mb-1">Roster</h2>
          <p className="prose-body mb-4 text-xs">
            Check the roles each person can run. A role with nobody checked stays
            open to every member.
          </p>
          {members.length === 0 ? (
            <p className="prose-body mb-4 text-sm">No members yet.</p>
          ) : (
            <ul className="mb-4 space-y-2">
              {members.map((m) => (
                <li
                  key={m.membershipId}
                  className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl border border-brand-border px-4 py-2.5"
                >
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="font-sans text-sm font-semibold text-brand-text">
                      {m.fullName}
                      {!m.active && (
                        <span className="ml-2 text-xs font-normal text-brand-muted">
                          inactive
                        </span>
                      )}
                    </p>
                    <p className="truncate text-xs text-brand-muted">
                      {m.email ?? "no email — can't get reminders or set blackouts"}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button onClick={() => void updateEmail(m)} className="btn-ghost text-xs">
                      Email
                    </button>
                    <button onClick={() => void toggleActive(m)} className="btn-ghost text-xs">
                      {m.active ? "Pause" : "Resume"}
                    </button>
                    <button onClick={() => void removeMember(m)} className="btn-ghost text-xs">
                      Remove
                    </button>
                  </div>
                  {activeRoles.length > 0 && (
                    <div className="flex w-full flex-wrap gap-x-4 gap-y-1.5 border-t border-brand-border/60 pt-2">
                      {activeRoles.map((r) => {
                        const has = caps.has(`${m.personId}::${r.id}`);
                        return (
                          <label
                            key={r.id}
                            className="flex items-center gap-1.5 font-sans text-xs text-brand-muted"
                          >
                            <input
                              type="checkbox"
                              checked={has}
                              onChange={() =>
                                void toggleCapability(m.personId, r.id, has)
                              }
                              className="h-3.5 w-3.5 accent-brand-teal"
                            />
                            {r.name}
                          </label>
                        );
                      })}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={addMember} className="grid gap-2 sm:flex sm:flex-wrap">
            <div className="relative sm:flex-1">
              <input
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  setBreezeLink(null);
                }}
                placeholder="Full name"
                className="input w-full"
                required
              />
              {breezeMatches.length > 0 && (
                <ul className="absolute left-0 right-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-xl border border-brand-border bg-brand-bg shadow-lg">
                  {breezeMatches.map((m) => (
                    <li key={m.breezeId}>
                      <button
                        type="button"
                        onClick={() => pickBreezeMatch(m)}
                        className="w-full px-3 py-2 text-left font-sans text-sm hover:bg-brand-surface"
                      >
                        <span className="font-semibold text-brand-text">{m.name}</span>
                        <span className="ml-2 text-xs text-brand-muted">
                          {m.email ?? "no email"}
                          {m.appPersonId && !m.needsLink && " · already linked"}
                          {m.appPersonId && m.needsLink && " · matches existing person"}
                        </span>
                      </button>
                    </li>
                  ))}
                  <li className="border-t border-brand-border/60 px-3 py-1.5 font-sans text-[11px] text-brand-muted">
                    From Breeze — pick one to link, or keep typing to add without a link.
                  </li>
                </ul>
              )}
            </div>
            <input
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="Email (optional)"
              type="email"
              className="input sm:flex-1"
            />
            <button type="submit" disabled={busy} className="btn-primary w-full sm:w-auto">
              Add
            </button>
            {breezeLink && (
              <p className="w-full font-sans text-xs text-brand-success sm:basis-full">
                Will link to Breeze person {breezeLink.name}
                {breezeLink.appPersonId && " (reusing their existing entry)"}.{" "}
                <button
                  type="button"
                  onClick={() => setBreezeLink(null)}
                  className="text-brand-muted underline underline-offset-2"
                >
                  Undo
                </button>
              </p>
            )}
          </form>
        </section>

        {/* roles */}
        <section className="card p-5">
          <h2 className="section-title mb-4">Roles</h2>
          {activeRoles.length === 0 ? (
            <p className="prose-body mb-4 text-sm">No roles yet.</p>
          ) : (
            <ul className="mb-4 space-y-2">
              {activeRoles.map((r) => (
                <li
                  key={r.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-brand-border px-4 py-2.5"
                >
                  <div>
                    <p className="font-sans text-sm font-semibold text-brand-text">
                      {r.name}
                    </p>
                    <p className="text-xs text-brand-muted">
                      {CATEGORIES.find((c) => c.value === r.category)?.label ??
                        r.category}
                    </p>
                  </div>
                  <button onClick={() => void removeRole(r)} className="btn-ghost text-xs">
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={addRole} className="grid gap-2 sm:flex sm:flex-wrap">
            <input
              value={newRoleName}
              onChange={(e) => setNewRoleName(e.target.value)}
              placeholder="Role name"
              className="input sm:flex-1"
              required
            />
            <select
              value={newRoleCategory}
              onChange={(e) => setNewRoleCategory(e.target.value)}
              className="input sm:w-auto"
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <button type="submit" disabled={busy} className="btn-primary w-full sm:w-auto">
              Add
            </button>
          </form>
        </section>
      </div>

      {/* upcoming blackouts */}
      {blackouts.length > 0 && (
        <section className="card p-5">
          <h2 className="section-title mb-3">Upcoming blackout dates</h2>
          <ul className="flex flex-wrap gap-2">
            {blackouts.map((b) => {
              const person = members.find((m) => m.personId === b.person_id);
              return (
                <li key={b.id} className="chip">
                  <span className="font-semibold text-brand-text">
                    {person?.fullName ?? "?"}
                  </span>
                  {b.starts_on === b.ends_on
                    ? prettyDate(b.starts_on)
                    : `${prettyDate(b.starts_on)} – ${prettyDate(b.ends_on)}`}
                  {b.reason && <span className="text-brand-muted">({b.reason})</span>}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* generate + notify */}
      <section className="card p-5">
        <h2 className="section-title mb-4">Generate schedule</h2>
        <div className="grid gap-3 sm:flex sm:flex-wrap sm:items-end">
          <div className="grid grid-cols-2 gap-3 sm:contents">
            <label className="block">
              <span className="mb-1 block font-sans text-xs font-semibold text-brand-muted">
                First Sunday on/after
              </span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="input sm:w-auto"
              />
            </label>
            <label className="block">
              <span className="mb-1 block font-sans text-xs font-semibold text-brand-muted">
                Weeks
              </span>
              <input
                type="number"
                min={1}
                max={52}
                value={weeks}
                onChange={(e) => setWeeks(Number(e.target.value))}
                className="input sm:w-24"
              />
            </label>
          </div>
          <button
            onClick={() => void generate()}
            disabled={busy}
            className="btn-primary w-full sm:w-auto"
          >
            {busy ? "Working…" : "Generate rotation"}
          </button>
          <button
            onClick={() => void notify("availability_poll")}
            disabled={busy}
            className="btn-secondary w-full sm:w-auto"
          >
            Send availability poll
          </button>
          <button
            onClick={() => void notify("reminder")}
            disabled={busy}
            className="btn-secondary w-full sm:w-auto"
          >
            Send reminders
          </button>
        </div>
        <p className="mt-3 text-xs text-brand-muted">
          Generating replaces any existing assignments in the window, honors
          blackout dates, and balances load using the last six months of
          history. Notifications cover the next two weeks; until the Resend
          domain is verified they're logged but not delivered.
        </p>
      </section>

      {/* schedule grid with reassignment */}
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title">Upcoming schedule</h2>
          <div className="flex flex-wrap items-center gap-2">
            {/* Exports the team on screen, including any roles whose slots are
                still open — handy for checking a rotation before sending it. */}
            <ScheduleExportMenu scope="team" teamId={teamId} weeks={52} />
            {dates.length > 0 && (
              <button
                onClick={() => void clearSchedule()}
                disabled={busy}
                className="btn-ghost text-xs text-brand-danger"
              >
                Clear schedule
              </button>
            )}
          </div>
        </div>
        {dates.length === 0 ? (
          <p className="prose-body text-sm">
            Nothing scheduled yet — generate a rotation above.
          </p>
        ) : (
          <>
            {/* Phones: one card per Sunday */}
            <div className="space-y-3 sm:hidden">
              {dates.map((date) => (
                <div key={date} className="card overflow-hidden">
                  <p className="border-b border-brand-border bg-brand-teal px-4 py-3 font-sans text-sm font-semibold text-white">
                    {cardDate(date)}
                  </p>
                  <div className="space-y-3 p-4">
                    {activeRoles.map((r) => {
                      const a = assignments.find(
                        (x) => x.service_date === date && x.role_id === r.id
                      );
                      if (!a) return null;
                      return (
                        <div key={r.id}>
                          <p className="mb-1 font-sans text-xs font-semibold text-brand-muted">
                            {r.name}
                          </p>
                          {assignmentSelect(a)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {/* Tablet & desktop: roles as columns */}
            <div className="card hidden overflow-x-auto sm:block">
              <table className="w-full min-w-[640px] font-sans text-sm">
                <thead>
                  <tr className="border-b border-brand-border text-left">
                    <th className="px-4 py-3 font-semibold text-brand-muted">Sunday</th>
                    {activeRoles.map((r) => (
                      <th key={r.id} className="px-4 py-3 font-semibold text-brand-muted">
                        {r.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {dates.map((date) => (
                    <tr key={date} className="border-b border-brand-border/60 last:border-0">
                      <td className="whitespace-nowrap px-4 py-2.5 font-semibold text-brand-text">
                        {prettyDate(date)}
                      </td>
                      {activeRoles.map((r) => {
                        const a = assignments.find(
                          (x) => x.service_date === date && x.role_id === r.id
                        );
                        if (!a) return <td key={r.id} className="px-4 py-2.5">—</td>;
                        return (
                          <td key={r.id} className="px-2 py-1.5">
                            {assignmentSelect(a)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
