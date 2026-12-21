---
layout: home
title: XC™ Circuit
titleTemplate: Build bots by connecting blocks

hero:
  name: XC™ Circuit
  text: Build bots by connecting blocks
  tagline: A desktop editor for Discord and Fluxer bots. Wire events, actions and values on a canvas, design messages and modals with live previews, work together live, and export a standalone Node.js project.
  image:
    src: /icon.svg
    alt: XC Circuit
  actions:
    - theme: brand
      text: Download
      link: /download
    - theme: alt
      text: Build your first bot
      link: /tutorials/first-bot
    - theme: alt
      text: Plugin API
      link: /api/

features:
  - icon: 🧩
    title: 282 blocks, not boilerplate
    details: Events start a flow, actions run in order along green wires, and values evaluate when needed. Covers Discord (Components V2, modals, slash commands, moderation, roles, voice, music), Fluxer 3.5 (Stage channels, forums, self-hosted instances), databases, timers, alerts and server tools.
  - icon: 🎨
    title: Visual builders with live previews
    details: Dedicated Embed, Layout (Components V2), Modal (radio groups, checkbox groups, checkboxes, file uploads), Canvas image and Slash Command builders — each with live previews and two-way Discord JSON sync.
  - icon: 👥
    title: Multiplayer live sessions & Git
    details: Co-edit one project in real time with end-to-end encryption, live Builder sync, role-based permissions, presence indicators and a shared Activity Log — plus built-in Git versioning and your own XC Circuit Host.
  - icon: ▶️
    title: Run, watch, fix
    details: Press F5 and your bot runs locally or on a remote server. Blocks light up as they execute with run times, hovering wires shows live values, and Try Zones retry or catch errors.
  - icon: 📦
    title: Deploy anywhere with Node.js
    details: Export a standalone folder that runs with node index.js, or push changed files directly over SFTP, Calagopus or your Host with a unified Local and Remote Console. Secrets stay in your OS credential store.
  - icon: 🔌
    title: Plugins & AI agents (MCP)
    details: Blocks are JavaScript or TypeScript files; editor plugins add panels, commands and checks. Built-in MCP support connects Claude, Cursor and VS Code directly to your open project.
---

<script setup>
import { withBase } from 'vitepress'
</script>

<div class="xc-home">
  <section class="xc-section">
    <div class="xc-section-head">
      <h2>One workspace from idea to running bot</h2>
      <p>Connect events, actions and values on a fast GPU-accelerated canvas. Inspect every field on the right, watch logs in the Console below, and let XC Circuit remember your open workspaces, builders and floating windows per project.</p>
    </div>
    <figure class="xc-figure xc-figure-hero">
      <img :src="withBase('/screens/hero.png')" alt="XC Circuit editor showing a /count slash command workspace, Inspector and Console" />
      <figcaption>The main editor: Workspaces and Slash Commands on the left, wired blocks framed by a note in the middle, Inspector on the right, and Console at the bottom.</figcaption>
    </figure>
  </section>

  <section class="xc-section">
    <div class="xc-section-head">
      <h2>Design Discord messages, modals and images visually</h2>
      <p>Skip hand-writing nested JSON. Every builder shows a live preview alongside values from earlier blocks and converts cleanly to and from Discord's JSON format. <a :href="withBase('/explanations/builders')">Read the Builders guide</a>.</p>
    </div>
    <div class="xc-grid-2">
      <figure class="xc-figure">
        <img :src="withBase('/screens/layout-builder.png')" alt="Layout Builder designing a Discord Components V2 container with a select menu and buttons" />
        <figcaption><strong>Layout Builder (Components V2)</strong> — Containers, markdown text, sections, separators, select menus and button rows with live Discord preview.</figcaption>
      </figure>
      <figure class="xc-figure">
        <img :src="withBase('/screens/embed-builder.png')" alt="Embed Builder with author, fields, footer, live Discord preview and Values from earlier blocks" />
        <figcaption><strong>Embed Builder</strong> — Rich embeds with colour picker, fields, author, footer, timestamps and live <code>${…}</code> value chips.</figcaption>
      </figure>
      <figure class="xc-figure">
        <img :src="withBase('/screens/modal-builder.png')" alt="Modal Builder showing text inputs, radio group, checkbox group, checkbox and file upload with live preview" />
        <figcaption><strong>Modal Builder</strong> — Build interactive forms with text boxes, select menus, radio groups, checkbox groups, checkboxes and file uploads.</figcaption>
      </figure>
      <figure class="xc-figure">
        <img :src="withBase('/screens/canvas-builder.png')" alt="Canvas Builder designing a Rank card with avatar, gradient progress bar and preview values" />
        <figcaption><strong>Canvas Builder</strong> — Drag, resize and style welcome, rank and profile cards with dynamic <code>${…}</code> text, avatars and progress bars.</figcaption>
      </figure>
    </div>
  </section>

  <section class="xc-section">
    <div class="xc-section-head">
      <h2>Build together live — or version everything in Git</h2>
      <p>Invite teammates with an encrypted link for live co-editing with role-based permissions and live Builder sync, or keep every revision in GitHub, GitLab, Gitea or your own Host. See <a :href="withBase('/explanations/live')">Live sessions</a> and <a :href="withBase('/explanations/git')">Git sync</a>.</p>
    </div>
    <div class="xc-grid-2">
      <figure class="xc-figure">
        <img :src="withBase('/screens/live-session.png')" alt="Live session host panel with role presets, pending access requests and shared Activity Log" />
        <figcaption><strong>Role-based permissions &amp; Activity Log</strong> — Assign Viewer, Editor, Co-host or custom per-workspace roles, approve live access requests, lock or pause sessions, and jump straight to any edit.</figcaption>
      </figure>
      <figure class="xc-figure">
        <img :src="withBase('/screens/live-canvas.png')" alt="Canvas during a live session showing peer pointers, Builder badges and recent edit highlights" />
        <figcaption><strong>Live presence on the canvas</strong> — See teammates' cursors, selected blocks, active Builder badges and recent edit highlights in real time.</figcaption>
      </figure>
    </div>
    <figure class="xc-figure" style="margin-top: 20px;">
      <img :src="withBase('/screens/git-sync.png')" alt="Built-in Git sidebar and settings tab with changed files and version history" />
      <figcaption><strong>Built-in Git sync</strong> — Store, Fetch, browse earlier versions and resolve conflicts block-by-block without installing Git.</figcaption>
    </figure>
  </section>

  <section class="xc-section">
    <div class="xc-section-head">
      <h2>Deploy to any server and connect AI agents</h2>
      <p>Upload changed files automatically over SFTP, Calagopus or your own Host, monitor both local and remote runs in one Console, or pair Claude, Cursor and VS Code through MCP. See <a :href="withBase('/explanations/hosting')">Remote hosting</a> and <a :href="withBase('/explanations/ai-agents')">AI agents (MCP)</a>.</p>
    </div>
    <div class="xc-grid-2">
      <figure class="xc-figure">
        <img :src="withBase('/screens/remote-console.png')" alt="In-app Remote settings tab above the unified Local and Remote Console showing a running bot" />
        <figcaption><strong>Remote deployment &amp; Unified Console</strong> — Switch between Local and Remote in the title bar or Console to upload, start, restart and stream colour-coded server logs.</figcaption>
      </figure>
      <figure class="xc-figure">
        <img :src="withBase('/screens/ai-agents.png')" alt="AI agents MCP panel docked beside the canvas for Claude Desktop, Claude Code, Cursor and VS Code" />
        <figcaption><strong>AI agents (MCP)</strong> — One-click setup for Claude Desktop, Claude Code, Cursor and VS Code, backed by a standalone <code>xc-circuit-mcp</code> server.</figcaption>
      </figure>
    </div>
  </section>
</div>
