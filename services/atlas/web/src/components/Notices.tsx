// What needs a look, at the top of the Hardware, Network, Data, Media and Compliance pages.
import { ArchiveRestore, CircleAlert, KeyRound, Lock, Database, Disc3, HardDrive, Hourglass, Plug, Thermometer, TriangleExclamationPoint, Wifi } from "lucide-react";
import type { Notice } from "../lib/api";
import { Card } from "../lib/ui";
import { Row, Section, type Icon } from "./Rows";

const ICON: Record<Notice["kind"], Icon> = { disk: Hourglass, power: Plug, heat: Thermometer, wifi: Wifi, down: CircleAlert, missing: TriangleExclamationPoint, restore: ArchiveRestore, spread: Database, backup: ArchiveRestore, full: HardDrive, volume: Disc3, database: Database, secret: KeyRound, rule: CircleAlert, waiting: Hourglass, key: Lock };

export function Notices({ list, show, title }: { title?: string; list: Notice[]; show: (o: string) => () => void }) {
  if (!list.length) return null;
  return (
    <Section title={title}>
      <Card className="overflow-hidden">
        {list.map((n) => (
          <Row key={n.title} icon={ICON[n.kind]} tone={n.tone} title={n.title} text={n.text} onClick={n.open ? show(n.open) : undefined} />
        ))}
      </Card>
    </Section>
  );
}
