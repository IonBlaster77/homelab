// Compliance: the share of our rules' checks that pass, what to fix, which
// rules block a change, approved exceptions, and encryption keys.
import { useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { BadgeCheck, CircleAlert, CircleCheck, ClipboardCheck, Hourglass, KeyRound, Lock, ScrollText } from "lucide-react";
import { COLUMNS, Facts, Group, LabFrame, Line, LineChart, ListSheet, Logo, useOpen } from "../components/Details";
import { Notices } from "../components/Notices";
import { Row, Section } from "../components/Rows";
import { api, type Compliance, type Rule } from "../lib/api";
import { chartTime, dateText, REACH, ruleState, when } from "../lib/lab";
import { Card, fmt } from "../lib/ui";

const MANY = 20;
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

export function CompliancePage() {
  const q = useQuery({ queryKey: ["compliance"], queryFn: api.compliance, staleTime: 30_000, refetchInterval: 60_000 });
  const { o } = useSearch({ from: "/compliance" });
  const open = useOpen("/compliance", o);
  return (
    <LabFrame q={q} what="the rules' results">
      {(c) => {
        const blocking = c.rules.filter((r) => r.blocks);
        const reporting = c.rules.filter((r) => r.blocks === false);
        const quiet = reporting.filter((r) => !r.fail && !r.error && r.pass).length;
        const known = blocking.length + reporting.length > 0;
        const low = Math.min(...c.history.map((p) => p[1]), 95);
        return (
          <>
            <div className={COLUMNS}>
              <div>
                <Notices title="To fix" list={c.notices} show={open.show} />
                <Section title={c.history[0] ? `Since ${chartTime(c.history[0][0] * 1000, true)}` : "Over time"} note={`% of checks passing${c.fixed === null ? "" : `. ${fmt.format(c.fixed)} fixed this week`}`}>
                  <Card className="p-3.5">
                    <LineChart label="Share of checks that pass" unit="%" byDay min={Math.floor(low / 5) * 5} max={100} step={5} lines={[{ name: "Checks passing", points: c.history }]} />
                  </Card>
                </Section>
                {c.areas.length > 0 && (
                  <Section title="By area">
                    <Card className="overflow-hidden">
                      {c.areas.map((a) => (
                        <Row key={a.name} icon={a.fail ? CircleAlert : CircleCheck} tone={a.fail ? "warn" : "ok"} title={a.name} text={`${fmt.format(a.pass)} checks pass${a.fail ? `, ${fmt.format(a.fail)} to fix` : ""}`} onClick={open.show(`area-${a.name}`)} />
                      ))}
                    </Card>
                  </Section>
                )}
              </div>
              <div>
                <Section title="Rules">
                  <Card className="overflow-hidden">
                    {known ? (
                      <>
                        <Row icon={Lock} tone="ok" title={`${blocking.length} rules block bad changes`} text="Anything that breaks them is refused" onClick={open.show("blocking")} />
                        <Row icon={ScrollText} tone="off" title={`${reporting.length} rules only report`} text={`${quiet} of them have nothing failing right now`} onClick={open.show("reporting")} />
                      </>
                    ) : (
                      <Row icon={ScrollText} tone="unknown" title="Rule list not read yet" text="Which rules block is not known until the next run." />
                    )}
                    {c.exceptions && <Row icon={ClipboardCheck} tone={c.exceptions.some((e) => e.late) ? "warn" : "off"} title={`${c.exceptions.length} approved exceptions`} text="Left out of the score. Each has a reason and an end date." onClick={open.show("exceptions")} />}
                  </Card>
                </Section>
                <Section title="Encryption">
                  <Card className="overflow-hidden">
                    {c.certificates ? (
                      <Row icon={BadgeCheck} tone={c.certificates.weak.length ? "off" : "ok"} title={`${c.certificates.total - c.certificates.weak.length} of ${c.certificates.total} certificates are strong`} text="Checked by key type and size" onClick={open.show("keys")} />
                    ) : (
                      <Row icon={BadgeCheck} tone="unknown" title="Certificates not checked" text="The certificate check is not reporting." />
                    )}
                    {c.quantum && (
                      <Row
                        icon={c.quantum.waiting.length ? Hourglass : BadgeCheck}
                        tone={c.quantum.waiting.length ? "off" : "ok"}
                        title={`Ready for quantum computers: ${c.quantum.ready.length} of ${c.quantum.ready.length + c.quantum.waiting.length}`}
                        text={[c.quantum.ready.length && `Ready: ${list(c.quantum.ready)}.`, c.quantum.waiting.length && `Not yet: ${list(c.quantum.waiting).replace("The web", "the web")}.`].filter(Boolean).join(" ")}
                      />
                    )}
                  </Card>
                </Section>
              </div>
            </div>
            <Sheets c={c} open={open} />
          </>
        );
      }}
    </LabFrame>
  );
}

function RuleLines({ rules, show, area }: { rules: Rule[]; show: (o: string) => () => void; area?: boolean }) {
  return (
    <ul>
      {rules.map((r) => (
        <li key={r.id}>
          <button type="button" onClick={show(`rule-${r.id}`)} className="-mx-2 flex w-[calc(100%+1rem)] items-start gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-panel-2">
            <span className="min-w-0 flex-1">
              <span className="block break-words">{r.name}</span>
              <span className="block text-xs text-muted">{area ? r.area : [r.code, r.blocks === null ? null : r.blocks ? "Blocks" : "Only reports"].filter(Boolean).join(", ")}</span>
            </span>
            <span className={r.fail || r.error ? "text-p3" : "text-muted"}>{ruleState(r)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Sheets({ c, open }: { c: Compliance; open: ReturnType<typeof useOpen> }) {
  const rule = c.rules.find((r) => open.is(`rule-${r.id}`));
  if (rule)
    return (
      <ListSheet title={rule.name} text={[rule.code, rule.area].filter(Boolean).join(", ")} onClose={open.close}>
        <Facts
          rows={[
            ["Passing", fmt.format(rule.pass)],
            ["To fix", fmt.format(rule.fail)],
            ...(rule.error ? [["Could not be checked", fmt.format(rule.error)] as [string, string]] : []),
            ["When broken", rule.blocks === null ? "Not known yet" : rule.blocks ? "The change is refused" : "Only reported"],
          ]}
        />
        <p className="text-sm break-words text-muted">{rule.about}</p>
        {rule.failing.length > 0 && (
          <Group title="Not passing">
            {rule.failing.slice(0, MANY).map((f) => <Line key={f.text + f.name} name={f.name} text={f.text} value={`Since ${when(f.since)}`} />)}
            {rule.failing.length > MANY && <p className="py-2 text-xs text-muted">And {rule.failing.length - MANY} more.</p>}
          </Group>
        )}
        <ExceptionsFor rule={rule} c={c} />
      </ListSheet>
    );
  const area = c.areas.find((a) => open.is(`area-${a.name}`));
  if (area)
    return (
      <ListSheet title={area.name} text="Every rule in this area" onClose={open.close}>
        <RuleLines rules={c.rules.filter((r) => r.area === area.name)} show={open.show} />
      </ListSheet>
    );
  const secret = c.secrets.find((s) => open.is(`secret-${s.id}`));
  if (secret)
    return (
      <ListSheet title="Secret inside an image" text={secret.app} icon={<Logo icon={secret.icon} line={KeyRound} className="size-8" />} onClose={open.close}>
        <Facts rows={[["Image", secret.image], ["Severity", secret.severity], ["Found", fmt.format(secret.count)], ...(secret.reach ? [["Who can reach the app", REACH[secret.reach] ?? secret.reach] as [string, string]] : [])]} />
        <p className="text-sm text-muted">The scanner matches patterns, so it can be a sample or test key that ships with the app. Atlas shows where it is, never the secret itself.</p>
      </ListSheet>
    );
  if (open.is("blocking") || open.is("reporting")) {
    const blocks = open.is("blocking");
    return (
      <ListSheet title={blocks ? "Rules that block" : "Rules that only report"} text={blocks ? "A change that breaks one is refused" : "A change that breaks one still goes through"} onClose={open.close}>
        <RuleLines rules={c.rules.filter((r) => r.blocks === blocks)} show={open.show} area />
      </ListSheet>
    );
  }
  if (open.is("exceptions") && c.exceptions)
    return (
      <ListSheet title="Approved exceptions" text="Next to end first. Left out of the score." onClose={open.close}>
        {c.exceptions.map((e) => <Exception key={e.name} e={e} />)}
      </ListSheet>
    );
  if (open.is("keys") && c.certificates)
    return (
      <ListSheet title="Certificate keys" text={`${c.certificates.total} checked against our standard`} onClose={open.close}>
        {c.certificates.weak.length ? (
          <Group title="Smaller than our standard">{c.certificates.weak.map((w) => <Line key={w.text + w.name} name={w.name} text={w.text} value={w.key} />)}</Group>
        ) : (
          <p className="text-sm text-muted">All of them meet it.</p>
        )}
        {c.certificates.servers.length > 0 && <p className="mt-4 text-sm text-muted">Also smaller, and not in the count: the keys {list(c.certificates.servers).replace("The web", "the web")} make for themselves.</p>}
      </ListSheet>
    );
  return null;
}

function Exception({ e }: { e: NonNullable<Compliance["exceptions"]>[number] }) {
  return (
    <details className="border-line py-2.5 text-sm not-first:border-t">
      <summary className="flex cursor-pointer items-start gap-3">
        <span className="min-w-0 flex-1 break-words">
          {e.name}
          <span className="block text-xs text-muted">
            {e.rules.length} {e.rules.length === 1 ? "rule" : "rules"}
          </span>
        </span>
        <span className={e.late ? "text-p3" : "text-muted"}>{e.expires ? `${e.late ? "Ended" : "Until"} ${dateText(e.expires)}` : "No end date"}</span>
      </summary>
      <p className="mt-1.5 text-xs break-words text-muted">{e.reason || "No reason given."}</p>
    </details>
  );
}

function ExceptionsFor({ rule, c }: { rule: Rule; c: Compliance }) {
  const xs = c.exceptions?.filter((e) => e.rules.includes(rule.id)) ?? [];
  if (!xs.length) return null;
  return (
    <Group title="Approved exceptions">
      {xs.map((e) => <Exception key={e.name} e={e} />)}
    </Group>
  );
}
