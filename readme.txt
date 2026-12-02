# My Super Productivity App — Custom Fork Overview

A personal, keyboard-first fork of Super Productivity (Angular + Electron + Capacitor) focused on fast capture, TickTick-inspired layout ergonomics, Eisenhower prioritization, and a dedicated Markdown/Obsidian Notes workspace — while staying 100% local & privacy-first.

---

## Screenshots

1. Work View, Double Sidebar Rail & Floating `?` Shortcuts Menu
   ![Work View & Floating Shortcuts Menu](docs/screenshots/work-view-shortcuts-menu.png)

2. Command Palette (`Ctrl+K`) with Drill-Down Task Actions
   ![Command Palette](docs/screenshots/command-palette.png)

3. Dedicated Notes Page (`/notes`) — Split Markdown Workspace & Outline
   ![Notes Page](docs/screenshots/notes-page.png)

4. Eisenhower Matrix (`/eisenhower`)
   ![Eisenhower Matrix](docs/screenshots/eisenhower-matrix.png)

---

## What Changed & What Was Added

### 1. TickTick-Inspired UI & Double Sidebar Navigation
- Added a primary left icon rail (Tasks, Eisenhower Matrix, Notes, Calendar, Focus, Search, Settings) paired with a collapsible secondary drawer.
- Upgraded the Task Inspector sidebar with full task controls, inline pickers, optional completion time, parent navigation, and back history.
- Removed the old top header-bar notes toggle button in favor of the dedicated Notes page.

### 2. Dedicated Notes Page (`/notes`) + Obsidian Vault Explorer
- **3-Pane Obsidian-Style Workspace** backed by Super Productivity's existing synced Notes store (zero sync-schema changes):
  - **Left Pane (App Notes):** Live search, All / Pinned / Global / Project filters, Sort (Modified / Created / Title A-Z), collapsible Zen writing mode, and right-click context menus (Pin, Duplicate, Move to Project, Lock/Unlock, Color Accent, Create Task, Copy Markdown, Delete).
  - **Center Pane (Markdown Editor & Preview):** Edit / Split / Preview modes, 16-action formatting toolbar (H1-H3, Bold, Italic, Strikethrough, Lists, Checklist, Quote, Inline Code, Code Block, Link, Image, Table, Divider), editor shortcuts (`Ctrl+B`, `Ctrl+I`, `Ctrl+Shift+S`, `Ctrl+K`, `Ctrl+S`, `Tab`/`Shift+Tab`, auto-continuing lists on `Enter`), interactive preview checkboxes, and a toggleable Heading Outline (TOC).
  - **Right Pane (Obsidian Vault — Electron):** Pick any local Obsidian vault folder (stored locally in `localStorage`), browse/search the folder tree, expand/collapse all folders, view recent files, and right-click files (Open Preview, Open Edit, Open in Obsidian, Copy `[[wikilink]]`, Reveal in Explorer, Create Task).
  - **Read-Only by Default + Edit Toggle:** Obsidian notes open in fast read-only preview with YAML frontmatter tag/alias chips and clickable `[[wikilinks]]`; press **Edit** to modify and save back to disk (`Ctrl+S`), or click **Open in Obsidian**.
  - Drag-resizable left and right pane splitters.

### 3. Command Palette (`Ctrl+K`) + Drill-Down Task Actions
- WebStorm/Raycast-style fuzzy search across Actions, Navigation, and Tasks (`Enter` to open, `Shift+Enter` to start tracking).
- Press `->` or `Ctrl+Enter` on any task (or pick **Current task** at the top of Actions) to drill into task actions: Start/Pause, Done/Undone, Schedule Today/Tomorrow/Pick/Unschedule, inline Move to Project, inline multi-toggle Edit Tags, Duplicate, and Delete. Press `Esc` or `Backspace` to step back.

### 4. Global Quick Capture (`Ctrl+Shift+Space`) & Smart Inbox
- Floating Electron Quick Capture window to jot tasks straight to Inbox from anywhere on the desktop.
- Inbox defaults to showing unscheduled tasks with a quick toggle to show/hide scheduled items.

### 5. Richer Quick Add Syntax
- Added word-based priority short syntax (`!high`, `!urgent`, `!medium`, `!med`, `!low`) alongside existing date/tag/project parsing.

### 6. Floating `?` Shortcuts Menu
- Compact circular `?` button fixed in the bottom-right corner that toggles a curated popover of live keyboard shortcuts (automatically reflecting custom bindings) with a 1-click **View all shortcuts** link.

### 7. Eisenhower Matrix (`/eisenhower`) & Arrange Tasks
- Full 4-quadrant Eisenhower Matrix with cross-quadrant drag-and-drop, in-place reordering, collapsible grouped-by sections, "Only AI" filter, won't-do & completion date actions, and task context menu.

### 8. Day Log Calendar Mode & Google Drive Sync/Backup
- Added Day Log calendar mode with task preview blocks and relative backup dates.
- Added Google Drive sync & backup with unified 1-Client-ID Desktop/Android OAuth and loopback redirect hardening.

---

## Quick Start (Dev)
- Web dev server: `npm run startFrontend` (http://localhost:4200)
- Desktop Electron app: `npm start` (required for Global Quick Capture and Obsidian Vault explorer)
