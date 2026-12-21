import { CircleAlert, CircleCheck, Cpu, MonitorSmartphone, Radio, TriangleAlert, Zap } from "lucide-react";
import type { ActivityEvent } from "../../src/protocol";
import { formatClock } from "../lib/format";

function EventIcon({ event }: { event: ActivityEvent }) {
  if (event.kind === "host") return <Cpu size={15} />;
  if (event.kind === "client") return <MonitorSmartphone size={15} />;
  if (event.kind === "system") return <Radio size={15} />;
  if (event.kind === "alert") return <TriangleAlert size={15} />;
  if (event.tone === "good") return <CircleCheck size={15} />;
  if (event.tone === "warn") return <CircleAlert size={15} />;
  return <Zap size={15} />;
}

export function EventList({
  events,
  limit,
  showTime = true,
}: {
  events: ActivityEvent[];
  limit?: number;
  showTime?: boolean;
}) {
  const list = typeof limit === "number" ? events.slice(0, limit) : events;
  if (list.length === 0) {
    return <p className="empty-note">Nothing has happened yet. It will show up here.</p>;
  }
  return (
    <ul className="event-list">
      {list.map((event) => (
        <li key={event.id} className={`event-row event-row--${event.tone}`}>
          <span className="event-row__icon">
            <EventIcon event={event} />
          </span>
          <div className="event-row__body">
            <span className="event-row__message">{event.message}</span>
            {event.detail ? <span className="event-row__detail">{event.detail}</span> : null}
          </div>
          {showTime ? <time className="event-row__time">{formatClock(event.at)}</time> : null}
        </li>
      ))}
    </ul>
  );
}
