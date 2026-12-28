import type { CSSProperties } from "react";
import Icon, { type IconName } from "./Icon";
import { ART } from "./iconArt";

/** A page's icon in colour; one without a colour drawing falls back to the plain icon. */
export default function ArtIcon({
  name,
  size = "1.25em",
  className,
}: {
  name: IconName;
  size?: number | string;
  className?: string;
}) {
  const art = ART[name];
  if (!art) return <Icon name={name} size={size} className={className} />;
  return (
    <svg
      className={`icon art-icon${className ? ` ${className}` : ""}`}
      style={{ "--a": `var(--art-${art.a})`, "--b": `var(--art-${art.b})` } as CSSProperties}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
    >
      {art.shapes.map(([how, color, path], i) => (
        <path key={i} className={`art-${how} art-${color}`} d={path} />
      ))}
      {name === "prints" && <path className="art-tick" d="M15.3 17.6l1.6 1.6 2.9-3.1" />}
    </svg>
  );
}
