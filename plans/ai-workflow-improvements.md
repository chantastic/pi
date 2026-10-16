# AI workflow improvements

Status: planning only. Do not act on this file unless explicitly asked.
Source: review of 166 pi sessions (2026-10-13).

Context: `~/.agents` was reset to an empty repo on 2026-09-16. All global skills are gone, including `run-shutdown-ritual` and the writing guidance. `settings.json` still points at the now-missing `~/.agents/skills`.

## 1. Global AGENTS.md (environment facts + defaults) — [x] done

Lives at `~/.agents/AGENTS.md`. Pi reads it through a symlink at `~/.pi/agent/AGENTS.md`.

Highest leverage. Interview answers (2026-10-13):

Environment
- Keyboard: Dvorak. Key names mean Dvorak characters. "Physical" means QWERTY position.
- Terminal: Ghostty; herdr and tmux both in use. Don't assume one; avoid multiplexer-specific solutions unless asked.
- Editor: nvim (kickstart).
- Browser: Chrome for testing.
- Dirs: `~/Developer` projects, `~/Sites` sites, `~/internal-apps` work, `~/dotfiles` system (stow).
- `.config` is its own repo; `.codex` is owned by Codex.
- Hosted services: `auth.chan.dev`, `devices.chan.dev`, `captioner.chan.dev`.

Durable system
- Installing a tool: add to Brewfile / `bundle-node`, stow, commit. No asking.

Git
- Work vs personal: decided by git remote org.
- After a change: commit in logical chunks and push. Leave in-flight work alone.
- Personal repos: push to main. Work repos: open a PR.
- New repos: personal account, public.
- SSH remotes, never HTTPS.

Secrets
- 1Password via `op`. Work account for work repos, personal otherwise.

Building
- Hosting: Cloudflare Workers, auto-deploy on push to main.
- Scripts: whatever fits; bash when simple.
- Tests guard user experience. Test what the user sees, not internals.

Agent behavior
- Blocked (device unresponsive, flaky service): route around, keep going, report at the end.
- Dashboards: CLI/API → browser automation → Codex Computer Use handoff.
- If I repeat a request, you misunderstood. Restate it in one line before acting.

## 2. `media` skill — [ ] todo

Presets I keep re-explaining (wrap `~/bash/media`):
- YouTube loudness normalization.
- Social cut for X/LinkedIn: 1080p, H.264, faststart.
- Editor copies (.mov, Windows 10 compatible, lighter but high quality).
- Size cap (e.g. under 100MB for Facebook).
- Never touch originals; write output next to the source.

## 3. `captioner` skill — [ ] todo

- Use the hosted API at captioner.chan.dev, never computer use.
- Auth: default email kept in a private, untracked place. Store the token in Keychain so the OTP isn't needed every session.
- Write output next to the source file.

## 4. `codex-handoff` skill — [ ] todo

Standard brief: goal, exact steps, stop conditions, check saved values after reload, report format, link to the pi session. Also read the report I paste back.

## 5. Global `writing-voice` skill — [ ] todo

Zinsser: active verbs, short sentences, few adjectives. One sentence per line, double returns between ideas. No defensive writing aimed at an imagined skeptic. No AI tells. Don't clean up or soften my style.
Seed from `~/Developer/esptember/.agents/skills/write-esptember-day`.

## Conflict to settle — [ ] todo

`esptember/AGENTS.md` requires contract tests; mid-session I said to skip tests and make progress. Keep the rule on purpose or relax it.

## My habit

When I correct something the model couldn't know, add it to AGENTS.md instead of only fixing it in chat.

## Purge — [ ] todo

`rm -rf ~/.pi/agent/sessions/*` (166 files, 87MB) once the above is captured.
