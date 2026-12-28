import type { CSSProperties, ReactNode } from "react";
import ArtIcon from "./ArtIcon";
import type { IconName } from "./Icon";
import { artColor } from "./iconArt";

/** The icon's own colour, for the tile behind it. */
const tint = (icon: IconName) => ({ "--tint": artColor(icon) }) as CSSProperties;

/** A page's title, what the page is for, and its main actions (right). */
export default function PageHeader({
  title,
  icon,
  children,
  actions,
}: {
  title: ReactNode;
  icon?: IconName;
  /** A sentence or two under the title. */
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-head-text">
        <h2>
          {icon && (
            <span className="page-head-icon" style={tint(icon)}>
              <ArtIcon name={icon} size={25} />
            </span>
          )}
          {title}
        </h2>
        {children && <div className="page-sub">{children}</div>}
      </div>
      {actions && <div className="page-head-actions">{actions}</div>}
    </header>
  );
}

/** What a list shows when it has nothing in it, and how to change that. */
export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon: IconName;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state empty-rich">
      <span className="empty-icon" style={tint(icon)}>
        <ArtIcon name={icon} size={34} />
      </span>
      <p className="empty-title">{title}</p>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/** Grey shapes where content is about to load. */
export function Skeleton({ kind, count = 3 }: { kind: "cards" | "rows"; count?: number }) {
  return (
    <div className={`skeleton-${kind}`} aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skeleton-item">
          <span className="skeleton-line wide" />
          <span className="skeleton-line" />
          {kind === "cards" && <span className="skeleton-line short" />}
        </div>
      ))}
    </div>
  );
}
