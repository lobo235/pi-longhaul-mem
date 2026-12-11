# Setting up pi-longhaul-mem: instructions for an agent

You are a coding agent, and the person you work with asked you to set up **pi-longhaul-mem** (npm
`pi-longhaul-mem`), the durable-memory layer for the pi coding agent. It quotes a project's current
lessons — recorded by [pi-longhaul](https://github.com/lobo235/pi-longhaul) — into every later
session's system prompt. Follow these instructions in order. They are written for you, not for the
person; summarize them for the person only when that helps.

## Ground rules

1. **Ask one question at a time.** Each question comes with your recommendation and the reason for
   it, in one or two sentences. Wait for the answer before the next question.
2. **Read-only until a yes.** Detect first. Before you write or install anything, show the exact
   command or the exact diff, and wait for an explicit yes.
3. **Back up before you edit.** Before changing an existing file, copy it to
   `<file>.bak-<YYYYMMDDHHMMSS>` next to it, and say where the copy is.
4. **Never read secrets or conversations.** Do not open `auth.json`, any transcript under
   `sessions/`, or `.env` files. Never print an API key or the value of an environment variable
   that holds one.
5. **Finish with a summary**: what you changed, where the backups are, how to undo each change, and
   anything you recommend but did not do.

Below, `AGENT_DIR` means `${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}`.

## Step 1: Detect (read-only)

Run these and keep the results. Do not ask anything yet.

```bash
AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
pi --version
pi list                                   # installed packages; pi-longhaul-mem and pi-longhaul?
cat "$AGENT_DIR/pi-longhaul-mem.json" 2>/dev/null   # the opt-in file: present means opted in
ls .pi-longhaul-mem.json LESSONS.md 2>/dev/null     # the per-directory door and the handwritten file
echo "${PI_LONGHAUL_MEM-unset}"                    # PI_LONGHAUL_MEM=off switches mem off per folder
jq '{defaultProvider, defaultModel}' "$AGENT_DIR/settings.json" 2>/dev/null
```

Then work out:

- **pi version.** Compare `pi --version` with the versions in pi-longhaul-mem's `pi-compat.json`
  (in the installed package, or
  https://github.com/lobo235/pi-longhaul-mem/blob/main/pi-compat.json). Same `major.minor` as a
  listed version: fine. Otherwise mem still runs but warns once per session; tell the person.
- **pi-longhaul.** mem is a projection over pi-longhaul's `longhaul:lesson*` events: without
  pi-longhaul installed, nothing ever records a lesson and the extension renders an empty section.
  Check `pi list` for it.
- **A competing keeper.** Another extension may keep lessons for this cwd too. Search
  the installed extensions for one:

  ```bash
  grep -RlI --include='*.ts' --include='*.js' --exclude-dir=node_modules 'lessons-wiki.brief' \
    "$AGENT_DIR"/npm/node_modules/*/ "$AGENT_DIR/extensions/" "$AGENT_DIR/git/" \
    .pi/npm/node_modules/*/ .pi/extensions/ .pi/git/ 2>/dev/null
  ```

  A hit is not yet a keeper: open the handler and check whether it emits a `lessons-wiki.brief`
  entry. If it does for this cwd, mem still wins wherever mem is loaded and on: lessons-wiki asks
  `longhaul:lesson-kept`, sees mem's `true`, and steps aside for the session. Say so, and let the
  person decide whether to turn mem off here instead (question 3 below).
- **Foreign retirements.** Transcripts from before mem hold lessons-wiki ids (`L9`) mem never
  created. A supersede or lift naming one cannot be applied — mem does not hold that Lesson — so it
  is counted, warned about at session start, and listed by `lessons list` under
  "Lessons from another keeper". Check for these when recommending "keep mem" (question 3): the
  affected rules came back as current, and only the person knows which id was which.
- **Existing lessons.** `cat LESSONS.md` if it exists: handwritten bullets are the person's own
  words and always current. Count them for the summary.

Tell the person what you found in a few lines before asking anything.

## Step 2: Questions (only the ones that apply)

Skip every question the detection made irrelevant. Recommended answers are marked.

1. **Not installed yet:** "Install pi-longhaul-mem for your user with `pi install
   npm:pi-longhaul-mem`?" Recommend yes, for the user rather than one project, so every session
   gets it. If pi-longhaul is also missing, ask the same for `npm:pi-longhaul` in the same breath —
   mem without it records nothing. Do not run either until they say yes.
2. **The opt-in file is missing:** "Write `{}` to `$AGENT_DIR/pi-longhaul-mem.json` to opt in?"
   Recommend yes: the file's presence is the switch, and `{}` means every current lesson is
   injected verbatim under a 2,000-character budget. Offer the narrower alternative —
   `{"level": "minimal"}` injects only this directory's own LESSONS.md notes — and say that a raise
   above `full` is ignored with a warning.
3. **A competing keeper was found:** "lessons-wiki also keeps this cwd. Where mem is loaded and on,
   mem wins and lessons-wiki steps aside — the two never double up. Turn mem off for this folder
   instead?" Options: keep mem (recommended — its answers come from this directory's files); turn
   mem off here with `offFolders` or `PI_LONGHAUL_MEM=off` so lessons-wiki keeps it.
4. **LESSONS.md is missing and they want the handwritten door:** "Seed `LESSONS.md` with a bullet
   per lesson you already state often?" Show them the bullet format (`- <the lesson, in your own
   words>`, optionally followed by a `> <your quote>` line) and the `/lesson <text>` command that
   appends one without hand-editing. Only write what they dictate.

Do not ask about the other keys. Defaults are deliberate.

## Step 3: Write the opt-in file

Build the file from the answers. Include only keys whose answer differs from the default. If the
file exists, back it up and merge into it rather than replacing other keys. Show the diff, wait for
a yes, write it, then check it parses:

```bash
jq . "$AGENT_DIR/pi-longhaul-mem.json"
```

## Step 4: Load check (no model call)

```bash
pi --list-models > /dev/null
```

Then confirm the surface exists without spending a model call: the extension is listed by
`pi list`, the opt-in file parses, and (if they seeded it) every `LESSONS.md` bullet is a
`- ` line. A bullet the projection cannot parse is skipped silently, so show the person any line
that did not parse.

## Step 5: Live check (optional, one model call)

Ask first: "Open one session here and ask it what it already knows about this project? It costs
one model call." Only on a yes: start a pi session in the project directory and ask it to run the
`lessons` tool's `list` mode. The answer must show the current lessons (and any LESSONS.md
bullets); an off session shows none, which is the expected answer in that case.

## Step 6: Summary

Tell the person what changed, where the backups are, and how to undo each change:

- remove mem: `pi remove npm:pi-longhaul-mem`;
- turn it off for one folder: `PI_LONGHAUL_MEM=off` in that folder's shell, or list the folder in
  the user file's `offFolders`;
- restore a backup: copy the `.bak-…` file back.

Mention that `/lesson <text>` adds a lesson in their own words at any time, and that the README's
*Configuration* section explains every key you did not touch.