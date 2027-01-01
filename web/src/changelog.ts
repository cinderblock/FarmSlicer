// What's new, for the people using FarmSlicer (components/WhatsNewDialog.tsx).
//
// Newest first. One entry per release that changes something people see:
// the few changes worth knowing about as `highlights`, and small fixes
// summed up in one `fixes` line, never listed one by one. Written for
// users, not developers: what they can do now, not how it was built.
// `id` is the release date (YYYY-MM-DD); a second release on one day adds
// a suffix ("2026-10-24b"). web/test/whatsNew.test.ts checks the shape.
// (Not in src/data: the server build copies that directory.)

export interface ChangelogEntry {
  /** Unique, and sorts with the date: YYYY-MM-DD plus an optional letter. */
  id: string;
  /** The release date, YYYY-MM-DD (local time). */
  date: string;
  title: string;
  highlights: string[];
  /** The small fixes, summed up in a sentence. */
  fixes?: string;
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    id: "2026-12-31",
    date: "2026-12-31",
    title: "Compare any two jobs",
    highlights: [
      "Every job's page now has a Compare with… button. Pick another job to see which settings differ, the time and filament each takes, and the layers overlaid or side by side. Other slices of the same model come first in the list.",
    ],
    fixes: "Slicing no longer gets stuck at 5% on computers with more than 16 processor threads, pages update again on slow connections, settings don't show through the Slice button, and the 3D preview's Camera view button is now called Camera angle and is hidden for printers without a camera.",
  },
  {
    id: "2026-12-29",
    date: "2026-12-29",
    title: "See what's left to print over the video",
    highlights: [
      "When you compare video with the 3D model, what's left to print now appears faintly above the printed layers.",
      "On printer cards and in the camera window, the handle for comparing live video with the 3D model now only appears during a print. Recordings and timelapses still have it.",
    ],
  },
  {
    id: "2026-12-28d",
    date: "2026-12-28",
    title: "Filament inventory",
    highlights: [
      "The new Filament page shows how much filament there is, how fast it's used, and how long it lasts. Prints take what they use off their spools, and Bambu spools with an RFID tag are recognized automatically.",
      "Count unopened spools on the shelf, or give each one a number and a printed QR label. Scan it with a phone to put the spool in a printer or see what's left.",
      "People who manage the filament get a warning when something runs low. FarmSlicer drafts the refill order with quantities, prices, and links to open, email, or print. It never buys anything itself.",
      "Click or tap a spool on a printer's card to say which spool is loaded.",
    ],
  },
  {
    id: "2026-12-28c",
    date: "2026-12-28",
    title: "Color icons and tidier printer cards",
    highlights: [
      "Every page now has a color icon in the sidebar, in search, and in the page header.",
      "Printer cards are shorter and easier to scan: each spool is drawn in its filament's color and filled to show how much is left, and temperature bars fill as the printer heats.",
      "Reporting a problem moved to the top right of a printer's card. If you manage printers, it's in the ⋯ menu there, with editing and removing.",
    ],
    fixes: "Printer errors now show in red above the print, and short cards no longer stretch to match tall ones.",
  },
  {
    id: "2026-12-28b",
    date: "2026-12-28",
    title: "Compare with the model on any video",
    highlights: [
      "On the X1 Carbon and H2D, every video now has a handle at its right edge: on the printer cards, in the camera window, and on a print's page. Drag it left to see the sliced model over the video, and back to the edge to hide it.",
      "When FarmSlicer suggests a spool, it now prefers one with enough filament left, and the exact filament you sliced for.",
    ],
    fixes:
      "Videos no longer have black bars around them, except in full screen. The Bambu Lab H2D no longer refuses two-nozzle prints with \"The right nozzle is not matched with slicing file\", and its card highlights the spool it's actually using. Checks of how much filament a print needs no longer read too high. Add user is now at the top of the Users page.",
  },
  {
    id: "2026-12-28",
    date: "2026-12-28",
    title: "AI agents can see the bed",
    highlights: [
      "An AI agent connected to FarmSlicer can now take a picture with a printer's camera to check that the bed is empty before it starts a print. FarmSlicer never reuses an old picture: if the camera can't take a fresh one, it tells the agent why.",
    ],
  },
  {
    id: "2026-12-26",
    date: "2026-12-26",
    title: "High-flow Prusa printers accept standard-nozzle files",
    highlights: [
      "Prusa MK4S, CORE One, and CORE One L printers with a high-flow (HF) nozzle now accept files sliced for a standard nozzle. High-flow files still need a high-flow printer, and FarmSlicer now gives a clearer reason when a standard printer refuses them.",
    ],
  },
  {
    id: "2026-12-24",
    date: "2026-12-24",
    title: "Place parts in holes and under arches",
    highlights: [
      "On the Slice page, you can drag a part into a hole in another part, or under an arch, and slice them together. Parts count as overlapping only when they actually touch. Arrange and Fill still keep parts clear of each other's outlines.",
    ],
    fixes: "Painted colours, supports, and seams from a 3MF file stay intact when you open a paint tool. When you print, a printer that isn't open to you no longer shows as idle. The support material choice and the painting tools say more plainly what they do. Detailed models load faster in the 3D view when Edges is off. Volumic IDRE printers now use their standard profile by default instead of mirror mode.",
  },
  {
    id: "2026-12-23d",
    date: "2026-12-23",
    title: "Light 3D views",
    highlights: [
      "The model and G-code views can now match FarmSlicer's light theme. On your Account page, under Appearance, set 3D views to Match site. They stay dark until you do.",
    ],
  },
  {
    id: "2026-12-23c",
    date: "2026-12-23",
    title: "Search a model's own settings",
    highlights: [
      "On the Slice page, the settings panel now has an Objects tab. Select a model or a modifier there to search its settings, see the values it starts with, and change only what should differ.",
    ],
    fixes: "The Objects panel no longer covers the plate.",
  },
  {
    id: "2026-12-23b",
    date: "2026-12-23",
    title: "Jump to layers printed over air",
    highlights: [
      "Layers printed over air are now marked on the recording's time bar. A finished print's recording opens just before the first one, with buttons underneath to jump to them.",
    ],
  },
  {
    id: "2026-12-23",
    date: "2026-12-23",
    title: "Search every print setting",
    highlights: [
      "On the Slice page, open More settings and type what you want to change: brim, retraction, or ironing. Names from other slicers work too, such as perimeters or vase mode.",
      "Filter by Common, All, or Changed. The profile editor has the same search.",
    ],
    fixes: "Archimedean chords and octagram spiral infill, all-surface ironing, and the grid support pattern now apply instead of falling back to the default. Line widths can be set as a percentage. Combine infill layers is now an on/off choice.",
  },
  {
    id: "2026-12-22",
    date: "2026-12-22",
    title: "More accurate nozzle tracking",
    highlights: [
      "In Compare and the live layer view, the nozzle marker now stays closer to the real nozzle, slowing down for corners and following trips to the wiper and back.",
    ],
    fixes: "Long recordings stay in sync with the clock, and opening a print mid-layer now picks up where the print is instead of at the beginning of the layer.",
  },
  {
    id: "2026-12-21e",
    date: "2026-12-21",
    title: "Watch video and layers together",
    highlights: [
      "The print page has one switch: Video, Both, or Layers. Both puts the live video next to the layer view as it follows the print, or above it on a phone. Turning on Compare hides the separate layer view and switches to Video.",
      "A printer's camera window has the same switch while printing, and Open print takes you to the print page.",
    ],
    fixes: "In Both, and in the camera window, the layer view's colours and options are behind the Legend button.",
  },
  {
    id: "2026-12-21d",
    date: "2026-12-21",
    title: "The same form fields on every page",
    highlights: [
      "Pick a due date or an expiry date from a calendar, or type it.",
      "When something is missing or wrong in a form, the field says so right below it.",
      "In the G-code preview, Colour by Filament now shows a print in the colours of the spools it was sent to. Filaments with no colour set get a bright stand-in instead of grey. Turn on False colours to tell similar spools apart.",
    ],
    fixes: "When filament colours aren't set, jobs with several filaments now purge enough for any colour, and spool suggestions no longer favour grey. Set the colours to avoid extra waste. The label picker is no longer cut off in short lists, a join link's code only allows characters that work in a web address, and the Account page fits on a phone.",
  },
  {
    id: "2026-12-21c",
    date: "2026-12-21",
    title: "Tips on every page, on phones too",
    highlights: [
      "Hover over a button or badge for details. On a phone, press and hold a button, or tap a badge.",
      "In the queue, hover over or tap what's under Fits to see which printers are free, which need a filament change, or why none fit.",
    ],
    fixes: "Long print and slice names wrap instead of being cut off. When a printer's last print fails, its card shows which one it was. Click or tap an event in the webhook log to see what was sent.",
  },
  {
    id: "2026-12-21b",
    date: "2026-12-21",
    title: "Set exact numbers in the 3D view",
    highlights: [
      "Type a part's position, rotation, scale, or size, such as 12.345 mm, and press Enter. It stays as you typed it. Press Esc to go back to the old number. Holding an arrow key counts as one step for Undo.",
      "On phones, the Cut and painting panels now fit the screen. Scroll inside a long panel to see the rest.",
    ],
    fixes: "On phones, scale numbers are no longer cut off, and the Objects button no longer covers other buttons.",
  },
  {
    id: "2026-12-21",
    date: "2026-12-21",
    title: "See which printers you can use before you slice",
    highlights: [
      "Print on shows whether each printer is open to you, needs someone's approval, or isn't open to you, with your farm's note on who to ask or why.",
      "Hover over a button in the 3D view, or press and hold it on a phone, to see what it does.",
    ],
    fixes: "Quick Settings keeps the exact number you type, and settings given as a percentage stay a percentage. On phones, the 3D view stays put while you swipe through its buttons.",
  },
  {
    id: "2026-12-20b",
    date: "2026-12-20",
    title: "Go back in time, and compare a print with its model",
    highlights: [
      "A print's live camera and its recording now share one player. Open a print and click Video. On a Bambu printer, drag the time bar back to see what happened earlier. The live view stays in the corner. Click it to go back to live.",
      "On the X1 Carbon and H2D, you can compare a print with its model. Click Compare in the player, then drag the divider to slide between the video and the model at the same layer and camera angle. It works live, in the recording, and in the timelapse. In the 3D preview, click Camera angle to see the model from where the printer's camera sits.",
    ],
  },
  {
    id: "2026-12-20",
    date: "2026-12-20",
    title: "Camera previews on every printer, and specialty spools stay saved",
    highlights: [
      "Printer cards now show a camera preview that refreshes up to twice a second, or less often when many people are watching or your connection is slow. You can turn them off with the Previews button at the top of the Printers page.",
      "Click any preview for live video, then make it larger or full screen, zoom in and drag to look around, or save a snapshot. You can do the same on any print's page.",
      "Specialty filaments such as Glow, Silk, Marble, Sparkle, Galaxy, Wood, Metal, Translucent, Aero and CF/GF-filled spools are spotted automatically and never chosen by tray suggestions, the print queue, automatic send modes or AI agents.",
      "Click any loaded spool on a printer card to mark a reserved colour or personal spool as specialty (with a short note such as \"Sam's spool\"), or allow auto-pick on a specific spool.",
      "Specialty trays are marked in the AMS picker and filament list; choosing one when printing asks you to confirm before sending.",
    ],
  },
  {
    id: "2026-12-18",
    date: "2026-12-18",
    title: "Watch print videos",
    highlights: [
      "When your Bambu printer records a print, you can watch it without removing the SD card: open the print and click Video. The recording plays as one video, and you can skip to any point or download it. Nothing is loaded from the printer until you open it.",
      "If you turned on Timelapse when printing, the timelapse is there too.",
    ],
  },
  {
    id: "2026-12-14",
    date: "2026-12-14",
    title: "Say where it prints before you slice",
    highlights: [
      "The Slice page starts with Print on: pick a printer, or any free printer of one model, and the slice matches its nozzle and plate. Each printer shows whether it's free, and the Slice button names what it's slicing for. If your farm has one kind of printer it's picked for you, and the page remembers your last choice. Not sure yet? No particular printer lets you pick a model and nozzle yourself.",
      "Choosing a filament is one searchable list now: the spools loaded on the printer you're slicing for come first, with what's left on each, and picking one sets its colour too. If a filament isn't loaded there, the page says so and can switch you to a printer that has it. Print then starts with that printer and those trays already chosen.",
      "Slice it again for another printer, right from Print: your parts and settings carry over to that printer's own profiles and the spools it has loaded, and the Slice page shows what changed. A printer without the right spools offers Use its spools, to pick from what it has. Job pages link to the same parts sliced for other printers.",
      "Switching printers on the Slice page now keeps your quality and material instead of resetting them.",
      "Queue prints straight from the Slice page: a slice for one printer waits for that printer, and a slice for any printer of a model goes to the first one free. In Print, a busy printer lets you queue the plate for when it's done.",
      "Cleaner Slice settings: qualities read plainly (0.20 mm Standard), finest first. Quick Settings, changes by height, project, and where it slices sit under More settings, which sums up what's set while it's closed.",
    ],
  },
  {
    id: "2026-12-13",
    date: "2026-12-13",
    title: "Pick spools the way the AMS holds them",
    highlights: [
      "When you print, choosing which spool each filament comes from now shows the printer's AMS units, AMS HT and external spools as they sit, each tray with its colour, material and what's left, and on dual-nozzle printers which nozzle they feed. Click a filament, then its tray. Only trays holding the material it was sliced for are offered to start with; All materials shows the rest.",
    ],
  },
  {
    id: "2026-12-12",
    date: "2026-12-12",
    title: "Swapped a plate? Say so on the Slice page",
    highlights: [
      "Changed a printer's build plate or nozzle? Pick the printer on the Slice page and change it right there: it's saved on the printer for everyone, no admin needed. Admins choose who may (Settings): the printer's operators, anyone who may print on it, or printer managers only.",
      "Bambu, Klipper and Prusa printers now tell FarmSlicer which nozzle they have, so a nozzle swap is picked up by itself.",
    ],
  },
  {
    id: "2026-11-15b",
    date: "2026-11-15",
    title: "Find by label, and more say over sharing",
    highlights: [
      "In the search box (Ctrl+K or /), type label: and a label's name to see only the jobs, projects, printers and groups that carry it; it offers your labels as you type. Groups are in the search now too.",
      "Folders and libraries shared with you open in the Library like your own, under \"Shared with you\": browse their folders, starting from the folder you were given.",
      "Each group can turn public share links on or off for its own jobs, projects and folders (Settings tab), instead of one switch for the whole site.",
    ],
  },
  {
    id: "2026-11-15",
    date: "2026-11-15",
    title: "Watch it slice",
    highlights: [
      "While a job slices, the Preview shows it taking shape on the bed: each part's outlines first, then its walls, infill and supports as the slicer finishes them, and the layers filling in while the G-code is written. It works for slices on the server and in your browser, on the Slice page and on the job's page, and Cancel stops it from there. When it's done, the finished preview takes its place without a jump, from the same angle.",
    ],
    fixes: "Dragging a preview's layer slider keeps up with the pointer instead of trailing behind it, and a slice's progress bar keeps filling while the G-code is written instead of waiting near three quarters.",
  },
  {
    id: "2026-11-14f",
    date: "2026-11-14",
    title: "Multi-colour models, and more ways to edit them",
    highlights: [
      "Print in several colours: the Slice page lists the model's filaments, each with its own colour, and each model, or each part of it, picks which one it prints with. 3MF projects from Bambu Studio, OrcaSlicer and PrusaSlicer keep their painted colours, parts, modifiers and per-object settings, and get the filaments they need.",
      "Scale parts (all together or along one axis, by percent or to a size in millimetres) and mirror them. Each copy on the plate can be scaled on its own.",
      "Paint on models: filament colours, where supports must or mustn't go, where seams go, and fuzzy skin. Brush with a circle or a sphere, paint whole triangles, fill a smooth region or a region of one colour, or colour a band of heights.",
      "Cut a model on a plane: drag it into place and tilt it, keep both halves or one, turn the top half onto its cut face, and join the halves with plugs, dowels, snaps that click together, or dovetails that slide on (with a gap for glue).",
      "A model too big for the printer: Cut to fit cuts it into as few pieces as fit, joined by plugs or dowels, and lays them out over as many plates as they need.",
      "Split a model that's several pieces into models or parts, and merge two models into one.",
      "Change filament, pause, or swap the spool at a height (Changes by height, under the filaments), on every plate or just one: stripes of colour on any printer, inserts dropped in mid-print.",
      "Undo and redo every change on the plate (Ctrl+Z, Ctrl+Shift+Z); copy a part and paste it onto another plate (Ctrl+C, Ctrl+V); Auto orient (O) turns a part the way it prints with the least overhang.",
      "Select several parts with Ctrl+click, a Ctrl+drag box, or Ctrl+A, and move, copy, duplicate, delete or merge them together. Measure (U) shows the distance between two points, or the angle and gap between two faces.",
      "The Objects panel lists the models on the plate and what they're made of: rename them, add modifiers, negative volumes and support enforcers or blockers, and give a model or a modifier its own settings.",
    ],
    fixes: "3MF files slice on the server again (they failed with \"the file is empty\").",
  },
  {
    id: "2026-11-14e",
    date: "2026-11-14",
    title: "Sharing, and your signed-in devices",
    highlights: [
      "Your Account page lists the devices you're signed in on, when each was last used, and signs any of them out (or all but this one). Admins can do the same for someone else from the Users page, and remove a lost passkey or an API key.",
      "Share a job, a project, a folder or a whole group library with a person or a group: to look at, to use (print it, download the model, slice it again), or to edit (label and file it). The Share button is on each job and project, on your folders, and on a group's library; the Library's \"Shared with me\" lists what's been shared with you.",
      "If the site allows it, a public link shows a job, project or folder to anyone, even without an account: names, facts and plate pictures, no files.",
    ],
  },
  {
    id: "2026-11-14d",
    date: "2026-11-14",
    title: "Labels and folders",
    highlights: [
      "The Library is now a file browser: your sliced jobs and projects, and each of your groups', in folders. Drag a job or project onto a folder (or use its Move to) to file it; a group's managers arrange its folders.",
      "Put coloured labels on jobs, projects, printers and groups with the tag button in each list, and filter the lists by them. Your own labels are only yours; a group's managers can make labels its members share, and admins labels everyone sees. The Labels page renames, recolours and deletes them.",
    ],
  },
  {
    id: "2026-11-14c",
    date: "2026-11-14",
    title: "Who may use which printer",
    highlights: [
      "Admins can now say who may print on a printer, a pool or a printer model: everyone, certain people, a group, a role, or those signed off on it. Each rule lets them print, has their prints wait for approval, or keeps them off it.",
      "Certifications record who has been trained on what (\"H2D trained\", say), optionally for a set time; trainers sign people off, and rules can ask for them.",
      "The Send dialog says when a printer isn't open to you or needs approval, the queue shows plates that wait for approval on a printer, and your Account page lists your certifications and the printers you can't use freely.",
    ],
  },
  {
    id: "2026-11-14b",
    date: "2026-11-14",
    title: "Agents in your browser, groups from your slicer",
    highlights: [
      "An AI agent built into your browser can use FarmSlicer while you're signed in, with no API key: the same tools as connected agents, acting as you. It needs a browser with WebMCP (Chrome has it as a trial).",
      "Sending from OrcaSlicer, PrusaSlicer or SuperSlicer: type a group's name as the folder in the upload dialog, and the job is that group's.",
    ],
  },
  {
    id: "2026-11-14",
    date: "2026-11-14",
    title: "Roles: just the access each person needs",
    highlights: [
      "Admins can make their own roles from a list of permissions: a \"Printer admin\" who looks after printers without seeing accounts, or a group \"Approver\" who approves the group's prints and sees its library. Site roles are given on the Users page, group roles on a group's Members tab, and nobody can give a permission they don't hold.",
      "Accounts can be suspended instead of deleted: they can't sign in and their API keys stop working, with their history kept, until someone reinstates them.",
      "A new Audit log page shows who changed accounts, roles, groups and site settings, and what they changed.",
    ],
  },
  {
    id: "2026-11-13e",
    date: "2026-11-13",
    title: "AI agents can run the farm",
    highlights: [
      "AI agents such as Claude Code can connect to FarmSlicer's MCP server with one of your API keys: they can check printers, jobs, and the queue, queue plates, pause or stop prints, and set up projects, with exactly the key's permissions. Your Account page shows how to connect one.",
    ],
  },
  {
    id: "2026-11-13d",
    date: "2026-11-13",
    title: "Send from your slicer",
    highlights: [
      "OrcaSlicer, PrusaSlicer and SuperSlicer can send sliced plates straight to FarmSlicer: set it up as an OctoPrint print host with one of your API keys (your Account page shows how). \"Upload\" makes a job; \"Upload and print\" also puts the plate in the print queue.",
    ],
  },
  {
    id: "2026-11-13c",
    date: "2026-11-13",
    title: "Watch prints layer by layer",
    highlights: [
      "Open a print (from Prints, or a printer card's picture or name) to see its sliced plate follow the printer: everything printed so far and the layer it's on. Klipper and OctoPrint printers show the very move they're on; Bambu and Elegoo printers their layer, with the move in it estimated; PrusaLink printers an estimate from their progress. What's still to print is drawn faintly above it (turn that off under the preview's options).",
      "Every sliced plate's picture or name opens its preview: on Jobs, the queue, projects and the library. A preview's address keeps the plate and layer, so a link opens the same view.",
      "Models that haven't been sliced say \"Not sliced\" wherever they're listed, with a Slice button that opens them on the Slice page with their settings.",
    ],
  },
  {
    id: "2026-11-13b",
    date: "2026-11-13",
    title: "How much filament is left",
    highlights: [
      "Each AMS spool on a printer card shows how much filament is left, and the tray picker when sending a print shows it for every spool. FarmSlicer warns before a plate needs more than its spool has, and the queue won't send that plate on its own.",
    ],
  },
  {
    id: "2026-11-13",
    date: "2026-11-13",
    title: "A new look, a light theme, and search everywhere",
    highlights: [
      "FarmSlicer has a new look: clearer pages, a menu grouped by what you're doing, and a light theme. It follows your device's light or dark setting; pick one yourself from the button next to your name or under Account.",
      "Search: press Ctrl K (⌘K on a Mac), or /, anywhere to jump to a page, printer, job or project, or to change the theme.",
      "The Printers page shows the farm at a glance: how many printers are printing, idle, paused or need a look (tap one to see only those), and each printing card shows the percentage, time left and when it should finish.",
      "Jobs: find one by name, person or group, show only ready, slicing or failed ones, and drop a sliced file anywhere on the page to upload it.",
    ],
    fixes: "The Slice button stays in reach at the bottom of the settings, the queue shows each printer's next plate with its picture, and empty pages say what to do next.",
  },
  {
    id: "2026-10-26",
    date: "2026-10-26",
    title: "FarmSlicer as an app, with notifications",
    highlights: [
      "FarmSlicer can be installed as an app: “Install app” at the bottom of the menu puts it on your phone's home screen or your computer's app list, where it opens in its own window.",
      "Notifications: turn them on under Account and your phone or computer tells you when one of your prints fails or is stopped, even with FarmSlicer closed. Operators hear about their printers too, and you can also ask to hear when prints finish or wait for your approval. On iPhone and iPad, add FarmSlicer to your Home Screen first.",
    ],
  },
  {
    id: "2026-10-25",
    date: "2026-10-25",
    title: "Camera fixes",
    highlights: [],
    fixes: "A printer's camera picks up again after you switch away from the browser on a phone, and closing it no longer shows an error page.",
  },
  {
    id: "2026-10-24",
    date: "2026-10-24",
    title: "Recent slices, and updates that don't get in your way",
    highlights: [
      "The Slice page remembers your recent slices: slicing the same thing again shows the earlier result at once, and the Preview tab compares two slices, overlaid or side by side.",
      "This “What's new” window: it opens when something has changed, and “What's new” at the bottom of the menu shows it again.",
      "A new version no longer reloads the page while you work. It waits until you go to another page or step away, and a banner lets you load it sooner.",
      "The Slice page keeps your plate and settings when the page reloads, by hand or for an update.",
    ],
  },
  {
    id: "2026-10-23",
    date: "2026-10-23",
    title: "Filament mapping",
    highlights: [],
    fixes: "Bambu printers with an AMS take a print's filament from the AMS before an external spool.",
  },
  {
    id: "2026-10-20",
    date: "2026-10-20",
    title: "Projects and the print queue",
    highlights: [
      "Several plates per job: a job's parts can be spread over as many plates as they need.",
      "Projects: say how many of each part you need, and see how many have printed.",
      "The print queue: plates wait there for a printer, and “Send next” picks the next one that fits.",
      "After a print, record how it came out: good copies, failed ones and why.",
      "Printer pools and operators: people who run a set of printers can work the queue and control them.",
      "Hands-off printing: a printer can take the next plate from the queue by itself once its bed has been cleared (on printers that tell us the door was opened and closed).",
      "Plates are made automatically for parts a project still needs.",
      "Printer errors from Bambu printers now say what they mean.",
    ],
    fixes: "The G-code check reads the templates of Bambu Studio 2.5 and later.",
  },
  {
    id: "2026-10-16",
    date: "2026-10-16",
    title: "A fuller slicer",
    highlights: [
      "Several parts on one plate: add more models, duplicate a part, fill the plate, or arrange everything.",
      "A Supports section, on by default, with support materials and a check for overhangs that need support.",
      "A layer-by-layer preview of the G-code, on the Slice page after slicing and on each job's page.",
      "Jobs keep their models and settings: “Re-slice” opens a job again to change it, and jobs can be deleted.",
      "Dual-nozzle printers (H2D): each filament goes on a nozzle that has it loaded.",
      "“Send feedback” in the menu, to report a problem or suggest something. Errors in the app are reported automatically.",
      "Works on phones: a menu button instead of the sidebar, and lists as cards.",
    ],
    fixes: "Layout fixes on narrow windows and touch screens.",
  },
  {
    id: "2026-10-15",
    date: "2026-10-15",
    title: "Placing parts, and access from outside",
    highlights: [
      "Move, rotate and lay parts flat on the plate with handles, as in Bambu Studio; the slicer prints them where you put them.",
      "Accounts an admin approves can sign in from outside the local network, with a passkey.",
    ],
  },
  {
    id: "2026-10-13",
    date: "2026-10-13",
    title: "Printers of every make",
    highlights: [
      "Klipper (Moonraker), OctoPrint, Prusa (PrusaLink) and Elegoo Centauri Carbon printers, next to Bambu: status, sending, controls and cameras.",
      "Printers on the network are found automatically.",
      "Plain G-code from any slicer can be uploaded and sent.",
      "Every file is checked before it reaches a printer, and custom G-code that fails the check is held for review.",
    ],
  },
  {
    id: "2026-10-12",
    date: "2026-10-12",
    title: "Accounts, groups and printing",
    highlights: [
      "Sign in with a passkey: no passwords.",
      "Groups with shared libraries and print quotas; join links and guest accounts.",
      "Live printer status, sending jobs to printers, and following prints.",
      "Printer cameras, and pictures of what each printer is printing.",
      "Print rules with approvals, problem reports, pre-heating, and filament cost estimates.",
      "A Guide page explaining how printing works here.",
    ],
  },
  {
    id: "2026-10-11",
    date: "2026-10-11",
    title: "FarmSlicer is online",
    highlights: ["Slice on the server or right in your browser, with OrcaSlicer's printer profiles."],
  },
];
