# Skills manifest

Single source of truth for which skills each agent gets. `node bin/skills-sync.mjs`
writes it into `agents/<agent>.md` (preload = frontmatter `skills:`, shelf = a generated
block at the end of the body). Edit the table, then run the script. Do not edit those
generated parts by hand.

- **preload**: injected into the agent's context at startup (keep this list short, it costs tokens).
- **shelf**: only listed by name; the agent calls the skill when the task needs it.
- Put the word `plugin` in the note for skills that come from a plugin and are not in `~/.claude/skills/<name>/`.
- Skills not found in `~/.claude/skills/` (and not marked plugin) produce a warning, not an error.

<!-- Not assigned: bencium-controlled-ux-designer. It says "always ask before design decisions" and operatives cannot ask. -->

| skill | agent | mode | note |
|---|---|---|---|
| frontend-design | chameleon | preload | plugin |
| web-design-guidelines | chameleon | preload | |
| accessibility-scan | chameleon | preload | |
| webapp-testing | chameleon | preload | browser: Playwright via Bash, screenshots and console logs of the Cover's dev server |
| ui-ux-pro-max | chameleon | shelf | |
| accessibility-inspect | chameleon | shelf | |
| accessibility-fix | chameleon | shelf | |
| accessibility-diff | chameleon | shelf | |
| vercel-react-best-practices | forger | shelf | |
| vercel-composition-patterns | forger | shelf | |
| vercel-react-native-skills | forger | shelf | mobile projects only |
| frontend-state-networking-architecture | forger | preload | |
| frontend-security-a11y-observability | forger | shelf | |
| frontend-rendering-performance | forger | shelf | |
| frontend-rendering-performance | chameleon | preload | |
| frontend-security-a11y-observability | chameleon | shelf | |
| frontend-security-a11y-observability | counterintel | preload | no Skill tool, so preload only |
