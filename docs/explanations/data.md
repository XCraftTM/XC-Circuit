# Variables and stored data

Bots need to remember things: for a moment, while a command runs, or for months. XC™ Circuit has two tools for that.

## Variables: while the bot runs

Variables are set with **Set Variable** and read with **Get Variable** (or by name in [`${…}`](./expressions)). They live in memory and come in three scopes:

| Scope | Lives for | Use it for |
| --- | --- | --- |
| **Run** | one run, from its event to its end | a value you work out early and need later in the same flow |
| **Workspace** | as long as the bot runs, shared by the runs of one workspace | a cache, a queue for one feature |
| **Global** | as long as the bot runs, shared by everything | state the whole bot needs |

Variables are gone when the bot stops.

## Stored data: across restarts

**Set, Get, Increase and Delete Stored Value**, **List Stored Keys** and **Leaderboard** keep data in a file, so it survives restarts. Each value has a **key** (such as `xp`) and belongs to a scope:

| Scope | One value per… |
| --- | --- |
| Whole bot | bot |
| Server | server |
| User | user, in every server |
| Member | user in one server |
| Channel | channel |

So `xp` for *Member* gives everyone their own XP in each server, while `xp` for *User* follows a person across servers.

The data is kept in `store.json` directly in the bot's folder root (created the first time a block stores something). Older layout 2 projects still keep it in `.circuit/data/store.json` (and older exports in `data/store.json`). While you work in the editor, the **Bot Data** (Stored Data) view in the side bar shows it, and lets you inspect, edit or delete entries live.

![The Stored Data side bar view showing saved buckets and values](/screens/stored-data.png)

## Backups of bot data

A bot backs up its stored data when it starts and every 6 hours, keeping the newest 10 in `.circuit/backups/` (or a `backups` folder next to `store.json` in older layouts). If the data is empty or damaged at start, the bot asks whether to restore a backup or start empty (a dialog in XC Circuit, a question in the terminal when run directly).

## Timers: later, once

**Schedule** runs the **On Scheduled** blocks with the same name once, after a while (`30s`, `10m`, `1h 30m`, `3d`) or at a time (`2026-12-24 18:00`), with a **value** along: a text, or an object with what's needed later (`{ user, channel, text }`). For reminders, temporary bans, giveaways that end, a message that goes out on a day.

Timers are kept with the stored data, so they still run after the bot restarts. One that was due while the bot was off runs when it starts again, with **Late** saying by how much; turn off *Run missed ones* on On Scheduled to drop those instead. Users, channels and messages in the value come back as their data (id, name …), not as live objects: find the member again with its id when you need more.

- A **key** replaces an earlier timer with the same key: `remind-${user.id}` gives everyone one reminder at most.
- **Cancel Scheduled** removes timers before they run: by the id Schedule gave, by key, or all with a name.
- **List Scheduled** gives the waiting timers, soonest first.

**Every** is for things that repeat (every 10 minutes, every day at 9:00); it doesn't need saving.

## Files

The blocks in **Files** work directly in the **bot's folder root** — you can place files right in the root (`notes.txt`, `config.json`) or organize them into your own subfolders (`tickets/123.json`, `images/bg.png`). Older layout 2 projects and legacy exports still use `.circuit/data/files/` or `data/files/`.

To keep your bot and computer safe, file blocks follow three rules:

- **Inside the bot's folder only:** paths outside the folder (`..`, absolute paths, or symlinks pointing outside) are refused, so a bot can't touch the rest of the computer.
- **Protected system files are off-limits:** `.env` and `.env.*` (except `.env.example`), `.circuit/`, `.git/`, `node_modules/`, `index.js`, `package.json`, `package-lock.json` and `.gitignore` are blocked for both reading and writing, and hidden automatically by **List Files**.
- **`store.json` is write-protected:** **Write File**, **File Action** and **Download File** can't overwrite, move or delete `store.json` (or SQLite `*.db-wal` / `*.db-shm` journal files), so live stored data stays safe. **Read File** can still read `store.json` when you want to inspect or send a copy of it.

| Block | What it does |
| --- | --- |
| **Read File** | As text, JSON, a table (CSV: a list of rows, by the first line's column names), lines, or bytes. A missing file gives nothing (or an error, if you like). |
| **Write File** | Text, JSON, a table or bytes (a Build Canvas picture); replaces the file, or adds to its end (added text gets a line of its own; added rows no second header). |
| **List Files** | A folder's files, newest first, matching a name like `*.png` (protected system files are hidden). |
| **File Action** | Checks that a file is there, deletes, copies or moves it, makes a folder. |
| **Download File** | Saves a file from the web, or a message's attachment (at most 25 MB unless you say otherwise). An address that comes from `${…}` or a wire (one people type) may only go to the public web; *Private addresses too* lifts that for addresses only you choose. |

Each gives the file's whole **path** on disk, which Send Message's **Files** takes.

In the editor, the **Bot Data › Files** tab lets you browse, create, edit and delete files in the bot's folder directly (with protected system files kept out of sight). To open the folder in your computer's file manager, click the **Open project folder** button in the **Bot Data › Files** toolbar or in the **Workspaces** side bar header.

## In a database

Stored values can be kept in MariaDB, MySQL, PostgreSQL, SQLite or MongoDB instead of `store.json`, and the database blocks read and write your own tables there. See [Databases](./databases).

## In your own blocks

Blocks reach the same data through [`ctx.vars`](/api/ctx#vars) and [`ctx.store`](/api/ctx#store), so a custom block and the built-in ones share it.
