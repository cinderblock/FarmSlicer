import type { IconName } from "./Icon";

// The pages' icons in colour: two colours each, drawn for this app on the same
// 24-unit grid as Icon.tsx. They name a place (sidebar, page title, empty
// list, search). Buttons use the plain Icon, which takes the text's colour.

type ArtColor = "blue" | "indigo" | "purple" | "pink" | "red" | "orange" | "amber" | "green" | "teal" | "gray";

/** How a shape is drawn: `soft` a pale fill, `fill` a solid one, `line` a stroke. */
type Shape = [how: "soft" | "fill" | "line", color: "a" | "b" | "white", path: string];

interface Art {
  /** The main colour, and the one that picks out a detail (index.css `--art-*`). */
  a: ArtColor;
  b: ArtColor;
  /** Back to front. */
  shapes: Shape[];
}

const circle = (x: number, y: number, r: number) =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

export const ART: Partial<Record<IconName, Art>> = {
  // A printer's frame, its nozzle, and a part on the bed.
  printer: {
    a: "blue",
    b: "orange",
    shapes: [
      ["soft", "a", "M5.5 3h13A2.5 2.5 0 0 1 21 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18.5v-13A2.5 2.5 0 0 1 5.5 3z"],
      ["line", "a", "M5.5 3h13A2.5 2.5 0 0 1 21 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18.5v-13A2.5 2.5 0 0 1 5.5 3zM3 7.5h18"],
      ["fill", "a", "M8.5 6h7v3.2L12 12.7 8.5 9.2z"],
      ["fill", "b", "M7.5 14.3h9V18h-9z"],
    ],
  },
  queue: {
    a: "purple",
    b: "amber",
    shapes: [
      ["fill", "b", "M4.5 2.5h15A1.5 1.5 0 0 1 21 4v3a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 7V4a1.5 1.5 0 0 1 1.5-1.5z"],
      ["fill", "a", "M4.5 10.5h15A1.5 1.5 0 0 1 21 12v1.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 13.5V12a1.5 1.5 0 0 1 1.5-1.5z"],
      ["fill", "a", "M4.5 17h9a1.5 1.5 0 0 1 1.5 1.5V20a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 3 20v-1.5A1.5 1.5 0 0 1 4.5 17z"],
    ],
  },
  // A finished part on its plate, ticked.
  prints: {
    a: "green",
    b: "teal",
    shapes: [
      ["soft", "b", "M10.5 2.5L19 7v8.5L10.5 20 2 15.5V7z"],
      ["fill", "b", "M10.5 2.5L19 7l-8.5 4.5L2 7z"],
      ["line", "b", "M10.5 11.5V19M3 7.5V15l7.5 4"],
      ["fill", "a", circle(16.8, 16.8, 6)],
      ["line", "white", "M14 17l2 2 3.7-4"],
    ],
  },
  slice: {
    a: "orange",
    b: "pink",
    shapes: [
      ["soft", "a", "M12 12.5l9 4.3-9 4.2-9-4.2z"],
      ["line", "a", "M3 16.8l9 4.2 9-4.2"],
      ["line", "b", "M3 12.2l9 4.3 9-4.3"],
      ["fill", "a", "M12 3l9 4.5-9 4.5-9-4.5z"],
    ],
  },
  jobs: {
    a: "blue",
    b: "teal",
    shapes: [
      ["soft", "a", "M6.5 2.5H14l5 5v12a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2z"],
      ["line", "a", "M14 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2H17a2 2 0 0 0 2-2v-12z"],
      ["fill", "a", "M14 2.5l5 5h-5z"],
      ["line", "b", "M8 12.5h7.5M8 16.5h5"],
    ],
  },
  projects: {
    a: "amber",
    b: "orange",
    shapes: [
      ["fill", "b", "M3 6.5a2 2 0 0 1 2-2h4.2l2 2.5H19a2 2 0 0 1 2 2V12H3z"],
      ["fill", "a", "M3 10h18v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
    ],
  },
  // A spool from the side: two flanges, and what's wound between them.
  spool: {
    a: "indigo",
    b: "orange",
    shapes: [
      ["fill", "b", "M5 6h14v12H5z"],
      ["line", "white", "M12 6.9v10.2"],
      ["fill", "a", "M4 2.5h1.5A1.5 1.5 0 0 1 7 4v16a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 20V4A1.5 1.5 0 0 1 4 2.5z"],
      ["fill", "a", "M18.5 2.5H20A1.5 1.5 0 0 1 21.5 4v16a1.5 1.5 0 0 1-1.5 1.5h-1.5A1.5 1.5 0 0 1 17 20V4a1.5 1.5 0 0 1 1.5-1.5z"],
    ],
  },
  library: {
    a: "teal",
    b: "pink",
    shapes: [
      ["soft", "a", "M3.5 4h4.5v16H3.5z"],
      ["line", "a", "M3.5 4h4.5v16H3.5zM3.5 8h4.5"],
      ["fill", "a", "M9.5 4H14v16H9.5z"],
      ["fill", "b", "M15.3 5.2l3.7-1 3.3 14.3-3.7 1z"],
    ],
  },
  profiles: {
    a: "indigo",
    b: "pink",
    shapes: [
      ["line", "a", "M3.5 6h17M3.5 12h17M3.5 18h17"],
      ["fill", "b", circle(15.5, 6, 2.7)],
      ["fill", "a", circle(8, 12, 2.7)],
      ["fill", "b", circle(13.5, 18, 2.7)],
    ],
  },
  groups: {
    a: "purple",
    b: "blue",
    shapes: [
      ["fill", "b", circle(16.5, 8.5, 3)],
      ["fill", "b", "M14.5 13c4.2-1.1 8 1.7 8 6v1.5h-5.5a8.5 8.5 0 0 0-2.5-7.5z"],
      ["fill", "a", circle(8.5, 7.5, 4)],
      ["fill", "a", "M1.5 20.5a7 7 0 0 1 14 0z"],
    ],
  },
  tag: {
    a: "pink",
    b: "amber",
    shapes: [
      ["soft", "a", "M3 4.5A1.5 1.5 0 0 1 4.5 3H12l9 9-9 9-9-9z"],
      ["line", "a", "M3 4.5A1.5 1.5 0 0 1 4.5 3H12l9 9-9 9-9-9z"],
      ["fill", "b", circle(7.8, 7.8, 2)],
    ],
  },
  guide: {
    a: "teal",
    b: "teal",
    shapes: [
      ["fill", "a", circle(12, 12, 10)],
      ["line", "white", "M9.3 9.3a2.7 2.7 0 1 1 3.8 2.5c-.7.3-1.1.9-1.1 1.7v.3"],
      ["fill", "white", circle(12, 17, 1.3)],
    ],
  },
  users: {
    a: "blue",
    b: "green",
    shapes: [
      ["fill", "a", circle(10, 7.5, 4)],
      ["fill", "a", "M3 20.5a7 7 0 0 1 14 0z"],
      ["line", "b", "M19 7.5v6M16 10.5h6"],
    ],
  },
  user: {
    a: "blue",
    b: "blue",
    shapes: [
      ["fill", "a", circle(12, 7.5, 4)],
      ["fill", "a", "M4 21a8 8 0 0 1 16 0z"],
    ],
  },
  shield: {
    a: "green",
    b: "green",
    shapes: [
      ["fill", "a", "M12 2l9 3.4V12c0 5-3.8 9.1-9 10-5.2-.9-9-5-9-10V5.4z"],
      ["line", "white", "M8.3 12l2.7 2.7 4.8-4.9"],
    ],
  },
  key: {
    a: "amber",
    b: "orange",
    shapes: [
      ["line", "b", "M12 12l-8 8M7 17l2.5 2.5M4 20l1.5 1.5"],
      ["soft", "a", circle(15.5, 8.5, 5)],
      ["line", "a", circle(15.5, 8.5, 5)],
      ["fill", "a", circle(16.8, 7.2, 1.5)],
    ],
  },
  history: {
    a: "indigo",
    b: "teal",
    shapes: [
      ["soft", "a", circle(12, 12, 9)],
      ["line", "a", "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"],
      ["line", "b", "M12 7v5l3 2.5"],
    ],
  },
  feedback: {
    a: "pink",
    b: "purple",
    shapes: [
      ["soft", "a", "M5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H9l-5 4.5v-15A1.5 1.5 0 0 1 5.5 4z"],
      ["line", "a", "M5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H9l-5 4.5v-15A1.5 1.5 0 0 1 5.5 4z"],
      ["line", "b", "M8 8.5h8M8 12h5"],
    ],
  },
  reports: {
    a: "green",
    b: "blue",
    shapes: [
      ["fill", "a", "M4 12h4v8H4z"],
      ["fill", "b", "M10 4h4v16h-4z"],
      ["soft", "a", "M16 8h4v12h-4z"],
      ["line", "a", "M16 8h4v12h-4z"],
    ],
  },
  integrations: {
    a: "purple",
    b: "orange",
    shapes: [
      ["line", "b", "M9 3v5M15 3v5"],
      ["fill", "a", "M5 8h14v3a7 7 0 0 1-14 0z"],
      ["line", "a", "M12 18v3.5"],
    ],
  },
  settings: {
    a: "gray",
    b: "blue",
    shapes: [
      // Teeth, then the wheel, then its hub.
      ["line", "a", "M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"],
      ["soft", "a", circle(12, 12, 6.5)],
      ["line", "a", circle(12, 12, 6.5)],
      ["fill", "b", circle(12, 12, 2.7)],
    ],
  },
  box: {
    a: "orange",
    b: "amber",
    shapes: [
      ["soft", "a", "M12 3l9 5v8l-9 5-9-5V8z"],
      ["fill", "b", "M12 3l9 5-9 5-9-5z"],
      ["line", "a", "M3 8v8l9 5 9-5V8M12 13v8"],
    ],
  },
};

/** The colour a page goes by (its icon's main one), as a CSS value. */
export function artColor(name: IconName): string {
  return `var(--art-${ART[name]?.a ?? "blue"})`;
}
