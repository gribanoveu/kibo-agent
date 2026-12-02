# Changelog

## Unreleased

- 2026-12-02 The line under a new chat's box says what its numbers are: «262M токенов за неделю» and «35 дней подряд с агентом» — tokens this week, days worked in a row — and English says the same («262M tokens this week», «35-day streak with the agent»), where «{tokens} this week» and «{count}-day streak» left the reader to guess the unit and the subject
- 2026-12-02 The pull request row's merge button reads «Влить» instead of the borrow «Смёрджить»: the dialog, its title, the toast and the status follow — «Влить пулл-реквест», «Влить #117 … из … в … на сервере?», «Пулл-реквест #117 влит», «Готов к слиянию» — and so do the two hints that said «мердж» (the draft's, now «отметьте готовым к слиянию», and the token's, «для одобрения, слияния и создания»). The button keeps its size: it is laid out by its text, and «Влить» is shorter than what it replaced
- 2026-12-02 The thread stops bouncing when a round reads a note steered into it: after 2026-12-01's fix following no longer got lost, but the box still went down and back up at that moment. Two moves, neither of them the reader's — WebKit's scroll anchoring shifts the thread when the pending note is replaced by a `steer` block in its place (459px up in the live log of 2026-12-01), and the panel asked for the end again whenever the pending-note id changed, which a note being read does too. The box turns scroll anchoring off while it follows — the follower owns the position, and the anchor is a position it writes itself — and gives it back once the reader is away from the end, where nothing writes and the browser's anchor is the only thing holding their place. A note the round has read is no longer a send: another chat, a message sent or a note just steered glide to the end, while a reader who scrolled up to read the answer a note interrupted stays where they are
- 2026-12-01 The chat thread keeps following after a note is steered into a running turn: when a round read the note, WebKit's scroll anchoring moved the thread 459px up in one scroll event — a block replaced at the end of the thread, its height unchanged and not a resize to explain it — and the library, left to the direction of the read, took that for the reader scrolling up, so the answer streamed on out of sight until the thread was scrolled by hand. The following is let go by the reader's gestures now — the wheel, the scroll keys, a hand on the thread — and not by the direction of a scroll event: one step back nobody asked for is the browser's, and two in a row are a scrollbar's — while a box easing back from an overscroll is at its end the whole way, so its settle stays the thread's own
- 2026-11-30 The window speaks Russian: Settings → Language picks English or Russian (as the system's by default) and every screen follows it on the spot — Settings, the first run and its tour, the chat with its tool log and cards, the sidebar and the catalog, history, Overview, Artifacts, the board, recordings, the MongoDB page, the Kubernetes panel and the pull request strip — 2070 of the catalog's 2178 texts in each language, counts in their plural forms (`1 находка`, `2 находки`, `5 находок`), and dates and times read in the window's language rather than the system's. The keys the app answers to, the menus' hints, the session's tool calls and every refusal of a form are translated too, including the twenty-four of the MCP and hooks forms and the ones the backend names (`index.*`, `mcp.*`); what the model is told stays English — a reply is asked for in the chosen language in one line of the prompt, and the model's own answers are never translated
- 2026-11-30 The rest of the English a second pass found: the toasts a hook says ("Not while a turn is running", "Nothing saved to export yet"), the empty menu's "Nothing here yet" and its narrowed "Nothing matches …", a closed MCP question's "answered"/"declined", the journal's "3 of 12", the catalog's own feature cards — name, summary and description now read from the catalog by the feature's id, so the Catalog is Russian too — the config paste's ten refusals ("Expected a key in double quotes"), the rewind note and the cache-miss marker, the Markdown window's three toolbar buttons, and the journal's "suspended"/"current branch". Dates, times and numbers follow the interface language as well (`locale()` and `<html lang>` were declared and never called), and a count in a message names its forms
- 2026-11-30 A text a screen shows is asked of the catalog and never written in the component, and a test holds it: `src/__tests__/interfaceLanguage.test.ts` reads the JSX of every component — a text node, or a `title`/`aria-label`/`placeholder`/`text` literal — and the properties `src/lib` hand a screen by (`hint`, `unavailable`, `error`…), failing on English prose that never went through `t()`. It found thirty-six texts the screen translations had missed on the first run, and twenty-nine more once it read the modules — the whole `/` menu, the system dialogs' titles and the configuration forms' refusals among them
- 2026-11-28 Meeting notes and dictation run on GigaAM v4: Russian calls and IT terms transcribed with fewer errors, English speech read correctly where the Russian-only v3 broke it; dictation keeps its speed, and the bundled model grows about 10 MB
- 2026-11-26 The macOS menu bar and the prompts for the microphone and the call's sound speak Russian on a Russian system; the menu follows the interface language kept in settings — the system's by default — ahead of the picker and the translated screens

## v0.15.0 — 2026-11-28

- 2026-11-27 A window with no provider has a first-run screen instead of a sidebar panel: a welcome, a provider picked from the ones the app carries or from the catalog, and its key checked against the provider's own model list before anything is saved — with “save anyway” when the provider refuses — then the extras worth turning on (and not the two that are DeepSeek's own, nor the one that keeps a voice print), and a last offer to be shown around the window: ten steps over the app itself — the two modes, the panel menu, the IDE layout, the terminal the agent only reads, Overview, the folder, the model with its ask/auto switch, the Catalog from its row in the sidebar to its filters, and a new chat — what the step names ringed and the rest dimmed, Escape or the cross to leave. The window behind the screen and behind the tour takes no press — the title bar's own buttons dimmed with it, the window's controls still live — and its keys are held; Skip is remembered, and the Getting started carousel is gone
- 2026-11-27 The step that asks for a key shows the provider's own mark above it: OpenAI's and Anthropic's wordmarks and DeepSeek's from the platform page, drawn inline in paths and in the theme's text colour, AlfaGen's in the red it is drawn in and Ollama's llama beside them — the two that are a symbol without letters carry their name inside the same drawing; a provider the app knows by name only through the catalog, or an endpoint of your own, keeps the word alone
- 2026-11-27 A "back to the end" button floats over the thread in both chat panels, shown once the reader has scrolled away from it — one press and the thread glides back to the end and follows the answer again; it goes as soon as the reader asks for the end (a send, a click, a steered note), not when the spring arrives, and its comings and goings never repaint the conversation behind it
- 2026-11-27 The chat thread keeps its end by `use-stick-to-bottom` — the library written for streaming AI chat — instead of the hand-written heuristic: a streamed answer is chased by a spring rather than snapped a frame late, the wheel and the scroll keys let go at once, and a preview's, a diff's or a tool output's own scrolling does not take the thread with it. Opening another chat lands at its end at once, while a message just sent glides there, and the way back to the end is a glide the wheel can cancel. The thread no longer loses its end when the message box shrinks after a send, when the window grows taller, or when WebKit reports a scroll position a frame behind the last one it wrote
- 2026-11-25 A chat keeps the provider and model it was begun on: switching the model in one chat leaves its neighbours and the next new chat where they were, and a chat whose provider was removed switches once to the active one and stays there. The chip, the thinking level, the balance, the context meter and the data policy follow the open chat's own provider; "auto" keeps following its provider's pin, and Settings → Models says its pick is for new chats
- 2026-11-25 A provider's name in the model menu is a band across it, a shade darker than the menu's own ground, edge to edge — a shelf over its own models rather than another row among them
- 2026-11-25 The answer no longer steps down as the agent finishes: the ticking clock and the "Worked for…" line that takes its place were 14px apart in height, and a thread pinned to its end pulled the whole answer down by the difference — the last turn's line now keeps the clock's box, so the swap moves nothing
- 2026-11-25 Chat mode's role is picked from small chips under the message card — Assistant, Kubernetes and Prototype, each its own press with its sign and what it is for, instead of a menu to open; the row is one tab stop and the left and right arrows move the choice, the keys named in the shortcuts dialog. A chat under way keeps its own chip, marked and not a press, and the strip inside the card is left to what the message goes out with
- 2026-11-25 A new chat is a start screen: the wordmark and the message box under it as one card — narrower than the column a conversation is read at, three lines of room to write in, rounder corners, a filled round send button with the attach button a bare glyph beside it, and the folder, its branch, the model and the approval mode drawn inside the card's lower edge; the cursor is in the box as the window opens and it asks "Ask anything, or describe a task…", the context ring waits for the first message — what an empty chat already carries is read in Overview — and the first message drops the card back under the thread at the reading width. Under the card, one line — `today 3.4M · 1.2B this week · 14-day streak` — takes the place of the five-part statistics line, which stays whole in Settings → Usage; the week is the calendar's, Monday to Sunday, so it starts again on a Monday rather than sliding, the run of days is counted over everything, so a streak longer than the week beside it still stands, and a day with nothing spent yet drops its part rather than reading zero. Chat mode's start screen keeps the same mark and the same card. On a narrow column the card keeps the ordinary box's margins and its strip wraps to a second row, so the folder and its branch are read whole instead of as initials. With no folder open the screen offers the last three folders opened as a press each, and the picker for the rest
- 2026-11-25 The answer's tail stays where it is while the next message is typed: the box was collapsed to its smallest on every keystroke to be measured, the thread above it grew for that layout pass, and a thread read at its end was clamped there — the end popping out of view and back with each letter; text that only got longer is measured in place now, and deleting it, or the column changing width, measures from the top as before
- 2026-11-25 The model menu in the message box is read by provider — the provider's name once, over its own models, instead of `provider/model` on every row that made a long list one wall of the same word; typing into it narrows the list and keeps the name of whatever group is left
- 2026-11-25 Choosing in the message box's settings panel works again: the menu is drawn in the viewport, so a press on an option counted as a press outside the panel — the panel closed and took the option with it, leaving the mode one-way (an Analyst that could not go back to Agent) and every model or thinking pick lost; the same press no longer closes a sheet or a dialog the menu belongs to, the branch list in Create pull request included
- 2026-11-25 The macOS build ships signed with a Developer ID and notarized by Apple: the DMG opens on a machine that did not build it, without the Gatekeeper warning and the right-click → Open detour, and the microphone and system sound, once allowed, stay allowed after an update instead of macOS asking again; the workflow signs only when the certificate is in the repository's secrets, and an ad-hoc build stays what it was
- 2026-11-24 Meeting notes tell the voices apart by a diarization — pyannote's segmentation and campplus, the model arriving by script — rather than by the words' embeddings alone, so a short reply joins the person who was interrupted instead of becoming a speaker of its own; the segmentation model is 5.7 MB, and a build without it keeps the old clustering
- 2026-11-24 The context panel says what the window holds and nothing more — the line under the total naming where the number came from ("The provider's count for the last request, plus what was added since") is gone from the ring's popover and from Overview alike
- 2026-11-24 A background process that ends in the chat keeps its command to three lines, the rest behind "Show more" — a script started in the background no longer fills the thread with a wall of text
- 2026-11-24 A Bitbucket server whose name does not resolve — a DNS or a VPN that is down — leaves the branch in Overview to itself instead of printing `io: failed to lookup address information…` under it, as any other server that cannot be reached
- 2026-11-24 The certificate a Bitbucket server presents is shown by name — who it is issued to, who issued it, until when, and whether it is self-signed or expired — with its SHA-256 fingerprint on one line and a Copy button to compare it with the one your IT gives; the root of the chain is offered even when the server sends it out of order
- 2026-11-24 Adding a Bitbucket server whose certificate is not trusted: "Fetch certificate" takes it from the server over a handshake that sends no token and asks for nothing, shows its SHA-256 fingerprint to compare with the one your IT gives you, and puts it in the form only when you accept it — Check and Save stay yours
- 2026-11-24 A feature's panel in the Catalog opens with one line about what it is and a switch that shows whether it is on — the long description, the file it keeps and what the build defaults to are behind "More about …", so turning a feature on or off is the first thing on screen rather than the last
- 2026-11-24 Board, Bitbucket and Keyboard layout correction are on in a fresh install — no choosing needed — and any of them turns off in the Catalog, where the panel now says whether a feature is on until you choose otherwise
- 2026-11-24 The Catalog's feature panel has two tabs — Settings and Tools — where the tools a feature gives the model, and where they are offered, are read apart from turning it on and off, and a feature that gives no tools says so instead of showing an empty list; the pull request feature is called Bitbucket there, and the panel says whether a feature is on until you choose otherwise
- 2026-11-24 A menu opens over the panel or dialog it belongs to instead of being cut off by its edge — the branch list in Create pull request, whose last entries were half shown — no narrower than the field it hangs from, so filtering its options does not resize it, and closes when whatever holds its trigger scrolls or the window is resized
- 2026-11-24 The chat thread no longer moves while a message is typed into the box for the next one: the box grows a line and the thread with it shrinks, and the follow-the-end scroll used to treat that as the answer growing — what was being read jumped up a line per line typed, with the agent at rest; the end still follows the answer as it streams and comes back when the message is sent
- 2026-11-24 The Create pull request dialog offers the branch to go into as a list of this folder's own branches — the default branch first, the branch the pull request comes from left out — with a field for one the folder has not read, taken as it is typed and narrowing the list to what matches, and saying when nothing does; Escape closes that list first and the dialog after it
- 2026-11-24 The pull request row in Overview is its title over one line — "1/1 approved · Ready to merge" — with whether it can go in at the end of that line instead of on its own, and the number and the repository name, which only cut that line short, moved into its tooltip
- 2026-11-24 "N/M approved" on the pull request row in Overview is a button: the reviewers and their decisions open in a popover pinned to it, in the order of who holds the pull request up, instead of inside the row's own expansion — which now keeps the author, the target branch and the reasons it cannot be merged
- 2026-11-24 The pull request row in Overview keeps Open beside Merge — one word, the server and the number in its tooltip, so the two stand in one row even in a narrow panel — out of the ⋯ menu, which now holds only what changes the pull request and is not drawn at all when it has nothing of that left
- 2026-11-23 Work the review of your Bitbucket pull request from the chat: Resolve conflicts and Address comments buttons on the PR row in Overview and under the agent's answer put a ready request into the message box — the open remarks with their file, line and author, resolved ones left out; the agent reads all of them with `pullRequestStatus`
- 2026-11-23 On a wide monitor the conversation, in Agent and Chat modes alike, keeps a reading width (750px) and stays centred in the panel, instead of stretching across its whole width; the message box, its queue and the line under it stay centred with it, two percent of the text's width wider on each side
- 2026-11-23 The next-step buttons under an answer grow three kinds: update a worktree branch from its base when it falls behind (`syncBase`), remove a worktree nothing would be lost from (`cleanup`, stepping into the main checkout and opening the removal dialog), and the model's own suggestions — up to two short messages it writes itself, sent exactly as written when pressed (`message`); the plan button now opens the Plan tab, where the plan is read and implementation starts
- 2026-11-23 The chat thread keeps following a streaming answer under load: a scroll event reading an older position (WebKit's scrolling thread commits lag the stick) no longer passes for the user scrolling away, which stopped the auto-scroll until the next manual scroll; scrolling up to read still lets go at once, and scrolling back to the end picks it up again
- 2026-11-23 The context meter shows the provider's own count for the last request plus what was added since, instead of a characters-based estimate that under-counted Russian text and a thinking model's reasoning; the panel names which source the number is from, and auto-compaction folds at the real share of the window rather than late
- 2026-11-22 While a command runs, the folded working line shows the model's own description of what it does (`runCommand`'s `description`), falling back to the command line when there is none
- 2026-11-22 A Board card's description and comments keep their line breaks as typed: a single newline reads as a new line in the card's panel, not one flowing paragraph
- 2026-11-22 The Catalog's "Show all" is the last card of a cut section's grid, in the eighth card's place, instead of a link by the heading — it is clear the section shows only part of the list
- 2026-11-22 The empty chat screens in Agent and Chat drop their description paragraphs: the greeting, the suggestions and the Enter hint stay
- 2026-11-22 The wrong-layout hint sits above the message box instead of under it
- 2026-11-21 A turn's work survives a crash or a closed window: reopening the chat restores its history and transcript with an "interrupted" note, and a provider failure mid-turn keeps the work too; a cache miss now says what changed — the system prompt, the tool set, a message of the history, or the provider losing the cache; a tool list sent as a JSON string (`todo.ids`, `readFile.paths`, `semanticSearch.fts`) is read as the list instead of failing or searching for the brackets
- 2026-11-21 A narrow chat column (the IDE layout's, or one dragged thin): the message box takes the whole width with its buttons on a row under it and grows taller instead of scrolling inside itself, the Working line keeps time, tokens and processes on one line, and the checklist shows two rows with a done/total count beside them
- 2026-11-21 A file link with lines in an answer (`a.ts:42`, `a.ts:42-50`, `#L42-L50`) opens the file scrolled to those lines and lights them for a moment, in the tab the file already has
- 2026-11-21 Let the agent open the pull request of its branch on your Bitbucket — you approve it on a card that shows the server, the branches, the title and the description
- 2026-11-21 Ask the agent about the pull request of a branch: it reads the reviewers, the builds and why it cannot be merged from your Bitbucket, and changes nothing
- 2026-11-19 See the pull request of the branch you are on, from your Bitbucket Data Center, under the branch in Overview — whether it can be merged and why not, the latest build, its reviewers — and Create (as a draft too), Mark ready, Convert to draft, Approve or Unapprove, Merge and Open it from there; turn on Pull requests in Catalog and add the server and its token in its panel

## v0.14.0 — 2026-11-20

- 2026-11-20 A hairline ring just darker than the theme outlines the app window on macOS (uniform over the panels; Windows keeps its system edge)
- 2026-11-20 Scrollbars are narrower app-wide (6px), one style for every pane
- 2026-11-20 Done keeps the last 8 finished cards (was 5); an info hint on its header says older ones move to the Archive, and the Archive toggle's chevron sits at the row's right end
- 2026-11-20 Board columns are fixed boxes that fill the page: each scrolls its own cards with its header pinned, so a column's top and bottom stay in view; an open archive scrolls itself under its pinned Archive button
- 2026-11-20 A running helper's card shows its own live token speed and count (the estimate that used to sit on the Working line); the Working line keeps only the chat's own meter
- 2026-11-20 A helper's card shows a shimmering skeleton and “writing the task…” while the model is still writing its prompt, instead of an empty title
- 2026-11-20 Make a worktree straight from a branch row in the branch menu (a worktree-from-here action on each branch): created and opened at once, and reachable even while a turn locks branch switching
- 2026-11-20 Reorder the open folders in Agent mode from a section's ⋮ menu (Move up / Move down); the order is remembered across restarts
- 2026-11-20 A chat's ⋮ menu stays open while the agent replies: only scrolling the list that holds the row closes it, not the chat log's own autoscroll
- 2026-11-20 A folder's chat list in Agent mode shows its first four chats; the rest open with a "Show all" button, and a search still finds every chat
- 2026-11-19 The Board is kept in SQLite, `~/.kibo/board.db`: a card is a row, its tags and comments rows of their own; a board kept in `board.json` is taken in on first open
- 2026-11-19 Dictate a comment on a Board card, as a message is, while voice input is on
- 2026-11-19 Filter the Board by tag: the board's tags sit over the columns as toggles, with All to show every card again; a card added under the filter gets its tags
- 2026-11-19 Tag Board cards in their side panel — the box offers the board's tags as you type, or creates a new one; the tags show on the card and stay yours — the Assistant does not see them
- 2026-11-19 Board cards are keyed T1, T2… as issues in a tracker; a board kept before reads with the new keys
- 2026-11-19 Leave comments on a Board card in its side panel — written as Markdown, the newest first, counted on the card, and seen by the Assistant when it lists the board
- 2026-11-19 A card on the Board opens in a side panel, as an issue does in a tracker: its status and actions on top, its title and description (read as Markdown) edited in place, how far off its due day is; a new card is written and lands on top of To do, from the + in its heading
- 2026-11-19 The box under the message field picks a folder and a branch only for a new chat: a started chat shows its folder there and its branch in Overview
- 2026-11-18 Switching chats no longer shifts the Overview: the context card keeps its place with placeholders while the new chat's numbers are read
- 2026-11-18 Chat folders you made stand at the top of the sidebar, above the open folders' sections, and are shared by every project: one folder holds chats of several, each still opening in its own; folders of the same name made per project before become one
- 2026-11-18 Keep many folders open for little memory: only the folder on screen and folders with a turn running are indexed and watched, and search by meaning loads a model a third the size it was
- 2026-11-17 Pick a chat's folder when it starts: a new chat chooses its folder under the composer, a started one only names it; the list's head no longer has an Add folder button
- 2026-11-17 Fold a folder's section in the sidebar under its head; the chats below the pinned ones and the chat folders are one list, without Today and Earlier headings
- 2026-11-17 Hear and see when a turn ends or waits in a chat off screen, in any open folder; a worktree's section in the sidebar says whose worktree it is
- 2026-11-17 Come back to every folder open last time: the app reopens them all at launch, on the folder of the chat viewed last
- 2026-11-17 Move between folders and their chats while agents work: a turn goes on in its own folder and is saved there
- 2026-11-17 Keep several folders open at once: the sidebar lists each folder's chats, a chat opens in its own folder, and a folder is added beside the others or closed on its own
- 2026-11-16 With no model pinned (Auto), the line under the message box names the model that would go out — the provider's first — instead of "no model", and after a turn it shows the one actually sent
- 2026-11-16 `runCommand` takes a `description` — the agent explains in a few words what a command it runs does, and the explanation stands on the approval card beside the command line and names a background process when one ends; the approval decision still reads the command line alone
- 2026-11-16 A review's report in the chat shows its finding cards first: the reviewer's summary and the range it read fold behind a Summary toggle, open by default only when there are no findings
- 2026-11-16 The review and explore cards in the chat wear the robot icon, the same as the agent's sheet and the Subagent button
- 2026-11-16 A review subagent in Overview and the Agents tab is named by its focus when one was given, else by its brief's first line — not by a `task:` line of code that happened to be in the diff it reviews
- 2026-11-16 While subagents run, the Working panel shows their live speed and tokens as a line of its own, the run's sheet shows its speed too, and Overview gains a Subagents tokens row under Session tokens with an info icon explaining what each counts

## v0.13.1 — 2026-11-16

- 2026-11-16 On Windows a command the agent runs no longer flashes a console window: the release app has none of its own, so `taskkill` — which ends what a command leaves behind, on every run — was opening one

- 2026-11-15 The agent says what it started before a long build, test run or rollout wait, and looks for code by meaning first when it does not know where it lives
- 2026-11-15 Frost, a dark theme of frozen glass: on macOS the desktop shows through the window, blurred

## v0.13.0 — 2026-11-14

- 2026-11-13 Keyboard layout correction notices far more of what was typed on the wrong layout — whole phrases with short words like «я не знаю», English typed on the Russian layout, every wrong word in mixed prose — and stops offering to "fix" abbreviations (src, ctx), file paths, Russian loanwords and a word still being typed

- 2026-11-13 The message box keeps its height across the IDE layout switch: a line that wrapped while the chat was narrow is re-measured when the column widens — no keystroke needed to shrink the box back — and a line that wraps on the way in shows both rows at once

- 2026-11-13 A dot on a catalog card's icon when the catalog has a newer version of what is installed — skills, servers, runbooks, commands and hooks alike; changed-here entries wear it too, and the details' Update is where it points

- 2026-11-13 A helper run — a review, an explore — stands in the chat as a card of its own, like the background process's: what it was asked, the step it is on, how it stands in the badge — a click unfolds its steps, and a settled one its answer, with the run in the Agents tab a link away

- 2026-11-13 The knowledge base is gone, and with it `/analyze`: the Knowledge page, the four tools `knowledgeWrite`, `knowledgeSearch`, `knowledgeRead` and `knowledgeRelations`, the `## Knowledge` prompt block and the `knowledge` feature in the Catalog. Notes the agent keeps are `remember`, as before

- 2026-11-12 A review is an instrument of the agent, not a turn of its own: `/review` and the suggestion button send an ordinary message, the agent calls `review` itself — `from` and `to` naming the range, the chat's own commits found after a commit — and the review's card tells the whole story: the reviewer's steps, the budget note, the range it read and what it found, findings kept even when the review is stopped or runs out of rounds
- 2026-11-12 File chats under folders of their own: Move to folder on a chat's row opens a picker of the folders — No folder and New folder when the right one isn't there yet — and rename and delete sit on the folder's heading; a deleted folder leaves its chats in the list, and folders fold away with their state remembered
- 2026-11-12 Pin a chat from its row's menu and the sidebar holds it in its own Pinned group above the days, a small pin at the row's right edge; unpin and it sinks back to its day
- 2026-11-12 The plan opens in a sheet over the chat — ⌘3, or "Review the plan" — instead of taking the column's width, so the chat keeps its width and the plan is read on the room it needs
- 2026-11-12 The sidebar's Agent and Chat switch keeps its white raised pill, with the icon inside it in a muted accent instead of the full one, and the segment under the pointer shows a faint pill where it used to give nothing
- 2026-11-12 The sidebar's chat search follows the panel's width when it is dragged narrow, instead of running past its right edge
- 2026-11-08 The Agent and Chat message boxes can notice Russian or English typed in the other keyboard layout, even a wrong fragment beside intentional words in mixed prose, and offer a Fix button or ⌘/Ctrl+F correction, with the caret and ordinary Undo kept; on macOS and Windows the feature's optional Catalog switch also selects the corrected text's dominant installed layout — turn Keyboard layout correction on in the Catalog
- 2026-11-08 A review says what it is doing while it runs — the file it reads, the command it runs — instead of standing as a bare icon, and a helper's steps in the Agents tab and its sheet carry the app's own tool names
- 2026-11-08 The Catalog shows eight cards of each kind under All before "Show all", which opens that kind's tab with the whole list; MCP servers sit right under Skills
- 2026-11-08 A feature's card in the Catalog carries its own icon: the Meetings page's sound wave for Meeting notes, two people for Voice memory, the library for the knowledge base and a microphone for Voice input, instead of the generic puzzle piece
- 2026-11-08 Chat with DeepSeek search on and the search in Settings off no longer answers that search is unavailable: what the model is told of it follows the tools it is given
- 2026-11-07 A server installed from the Catalog can bring the config file it reads beside itself: Kibana's exact-index server gets `.kibo/kibana-sources.json` written into the open folder, and a file already there is left as it is

## v0.12.0 — 2026-11-07

- 2026-11-06 Voice input: dictate into the message box with the microphone button or by holding the right Option or Alt key, in Russian, recognized on this computer and with no sound kept; on in the Catalog
- 2026-11-06 Two modes instead of three: Analyst answers a systems analyst about how the system behaves, with the file and line as evidence, and Agent asked for a plan writes it, changes nothing and offers an Implement button; the mode picked stays for every folder
- 2026-11-06 In Overview, Instructions, Skills and MCP servers open their panels, and a back arrow returns from there to Overview
- 2026-11-06 The sidebar has Agent and Chat as one switch, a search over the chats, and the chats sorted under Today and Earlier, with New chat in the title bar, beside the sidebar's button
- 2026-11-06 The whole window speaks one design: one surface for the title bar and the side columns, the same section headings, fields and control sizes on every page, a quieter context legend, and a page's name in the title bar
- 2026-11-06 A message sent while the agent works is in the chat at once, marked "Not read yet" with a way to take it back, instead of a card over the box
- 2026-11-06 The chat's message box is one compact line: the folder and branch moved under it, the mode, model, thinking level, Worktree, approval and the folder's index went into one panel opened from the line "agent · model · level · ask", and what waits for the turn is shown as cards above the box; in a Kubernetes chat one chip under the box says the cluster and opens a panel of its own with the kubeconfig, context, namespace and the switch for changes — red for production, "changes" in amber while it is on
- 2026-11-05 The chat reads at its own base, a step above the app's own text size: all four steps ride on 14px where a chat's name in the sidebar is 13, so `small`, `medium`, `large` and `larger` are 12.9, 14, 15.4 and 16.8px where the chat used to start at 14.7 and reach 19.2
- 2026-11-05 A document in the knowledge base, a previewed text file in an Artifacts panel, and a meeting's notes, documents and transcript are set like the Catalog's details panel: their text at the sheet's own size instead of the chat's or the chrome's, so a paragraph and a heading no longer come out larger — or smaller — than everything around them
- 2026-11-05 The screens that install something read at the user's text size, as a page's sheet does — a server from the MCP panel and a server or hook from the Catalog: what they ask you to read and confirm is no longer at the chrome's two smallest steps
- 2026-11-05 A feature's panel in the Catalog has a switch for its tools: the MongoDB page can stay while the model no longer gets `mongo` — in chats and in folders alike — and the same goes for the Board, DeepSeek search and the knowledge base; a call from memory is told where the tools are given back
- 2026-11-05 A recorded call keeps its sentences whole: a quiet word of someone on the call stays theirs instead of landing on you as a one-word line
- 2026-11-05 Meetings tell people apart more reliably: a few noisy moments in a recording no longer leave two people sharing one speaker
- 2026-11-05 A picture attached for a message is that message's: the box waits for one still being read instead of sending the words without it, another chat opens with an empty box, a message coming back says which of its pictures did not fit rather than dropping them silently, and a draft without pictures clears the field — Chat mode's Send also sends a picture with nothing typed, and the attach button no longer greys out while a turn runs
- 2026-11-05 Opening a chat that had already finished, while the agent was still working in another, played the finish sound and showed its notification as if that chat had just ended — a status belongs to the chat it came from, and an approval card waiting in the chat opened is no longer announced either
- 2026-11-04 A picture is attached with a button beside Send, in the agent's chat and in Chat mode, instead of pasting or dropping it — the button follows one rule for every box: a model set to see pictures, or a Prototype chat, whose pictures are the page's assets whatever the model — and the picker offers PNG and JPEG only — a picture still being read and sanitized shows a spinner in its place in the row until it lands
- 2026-11-04 A message sent into a turn that is already running takes its pictures with it: a screenshot attached to the note reaches the model with the note and is drawn on its bubble, and a note taken back before a round reads it brings its picture home to the box — a message held for after the turn carries its pictures too, as does one typed while an approval card shows
- 2026-11-04 A panel that holds a page of its own — a prototype in the preview — drags by its edge again: the page inside no longer takes the pointer for itself, which stopped the drag at the panel's edge and left the resize cursor on the window
- 2026-11-04 Installing a server from the catalog asks for its `${NAME}` secrets on a step of their own, after the entry it is about to write — the dialog only has that step when there is something to fill
- 2026-11-04 An MCP server installs from a screen of its own: paste the JSON its README prints and the fields fill in — a paste that holds several servers lists them to choose from, and a name already in mcp.json is replaced where it stands — the fields sit in two columns, a step of their own says how the model reaches the server's tools and what happens to its results, and the last shows the entry that goes into the file, secrets already in place, before it does — a new server's tools are found with toolSearch until you say otherwise — and the name shows the prefix its tools will get, `mcp__name__tool`, with a warning when another server in the file already has it, and a word when nothing of the name survives it — Cyrillic is not typed into the name at all — and a `${NAME}` in its env or headers is asked for on a step of its own, as the catalog does, and written into the file in its place, nowhere else
- 2026-11-04 Overview no longer carries an Agent turns card: what is running and what ended is under Background, and a chat's helper agents are still listed in the Terminal's Agents tab
- 2026-11-04 An opened picture closes: clicking a thumbnail in a message draws the viewer over the whole window instead of inside the thread it was sent in, whose bottom fade cut it off — and its Close button is now where it can be reached
- 2026-11-04 A helper agent's panel opens on what it did and answered: the brief it was given — a review's is a whole diff — folds under "Brief" instead of a wall of prompt above its steps and answer
- 2026-11-04 A helper agent's answer opens the files it names: a path in its panel is a link that opens the file beside the chat, as one in an answer is
- 2026-11-03 The terminal opens under the message box, as wide as the chat, and keeps the height it was dragged to; Overview's Background and Agent turns cards still open it on the background processes and the helper agents
- 2026-11-02 Renaming a provider renames it: a save under another name no longer leaves the old one beside it, and the key and the pin come along instead of a second `alfagen` beside `alfagen-2`
- 2026-11-03 New app icon, with a transparent background around its rounded square; the empty Agent and Chat screens carry the "kibo" wordmark instead of the pixel dog head — the logo's own orange in every theme, its letters in the theme's ink

## v0.11.0 — 2026-11-03

- 2026-11-02 Run several Agent or Chat mode conversations at once with live status in the chat list; Agent chats also show their active-turn count in Overview, and when two tasks share a checkout the agent can offer to move its chat to a clean worktree and later offer a pull request back into the recorded base
- 2026-11-02 The card an MCP server asks through reads at its own size instead of the chat's — its message no longer stands twice the label above it — and its Send and Decline are drawn as the app's buttons rather than as bare text
- 2026-11-02 A review's card is drawn as Markdown, as an answer is — a finding's title, what it says and the reviewer's summary get bold, lists, links and `code` instead of the characters as written, and a fenced block in one reads as a block
- 2026-11-02 The text size chosen in Settings is no longer the chat's alone: a file as it renders, and what the sheets over a page hold — a helper agent's run, a knowledge document, a skill, a feature — read at that size too
- 2026-11-02 The agent says what it is about to do, and why, before its first tool call, and speaks up mid-task when something it found changes the plan — instead of narrating every call or saying nothing
- 2026-11-01 A half-written message stays in the chat it was typed in: switching to another chat, going between Agent and Chat or closing the window no longer carries it to the next chat or throws it away — and deleting the chat deletes it too
- 2026-11-01 Tide, a light palette in DeepSeek's brand blue: its near-white page and #4d6bfe accent, a step darker so links clear 4.5:1
- 2026-11-01 Clay, a third light palette with as little blue as a palette can carry — paper-toned ground, warm greys, rust accent — and the same or better contrast, AAA for body text
- 2026-11-01 Six palettes, each under a name of its own — Linen and Chalk light, Ember, Basalt, Iris and Fjord dark — instead of borrowing other editors' theme names
- 2026-11-01 AlfaGen, the bank's gateway, is offered as a provider with its certificate already trusted — nothing to find and paste — and OpenAI, Anthropic, DeepSeek and Ollama now stand at the top of the list instead of somewhere among two hundred
- 2026-10-30 The agent's opening thought folds into a "Thinking" line in the run list, like "Ran a command", instead of standing alone above the answer — click it to read the whole thought
- 2026-10-30 Messages waiting while the agent works line up with the message box and say when they are read — "Next step" or "After this turn" — and a long one opens whole on a click
- 2026-10-30 Millions of tokens read as millions — Session tokens in the context meter and a helper agent's run say 2.04M rather than 2040k — and a picture the composer refused can be closed
- 2026-10-30 Each chat keeps its own git branch: going back to a chat after another one switched the folder shows the folder's branch with the chat's own beside it, one click from switching back. A started chat can switch its branch between turns too — not while the agent works — and a Worktree tick is dropped when you open another chat
- 2026-10-30 A chat keeps its helper agents' runs and its background commands: reopened later or after a restart, its Processes and Agents tabs and the Background card still show what each helper did and answered and how each command ended, with the last of its output. Deleting a chat deletes that record and stops what it left running
- 2026-10-30 A helper agent's run opens in a sheet over the right side of the chat — from its explore row, Overview's Background card or the Agents tab — with the brief, its steps as they happen, what it cost, its answer and Stop; Escape or a click elsewhere closes it
- 2026-10-29 Editing AGENTS.md, a `remember` note or a knowledge document mid-chat no longer resends the whole conversation at full price: the agent's prompt stays as the chat began and the change reaches it as a short note, and `/init` and the agent keep progress out of AGENTS.md
- 2026-10-29 The Background card in Overview opens the Terminal on its Processes tab, and it, the Processes and the Agents tabs show only what the open chat started — the "N ended" count follows you to another chat or folder instead of piling up since launch
- 2026-10-28 Let the agent read your MongoDB: turn on "Open to the agent" for a connection on the MongoDB page, and in any mode — and in the assistant chat — the agent finds a collection by its name, looks at its fields, finds, counts and aggregates documents and lists indexes; it writes nothing, and fields named like passwords or tokens reach it as `<redacted>`
- 2026-10-27 Choose which microphone a call is recorded from in the Meetings page's recording settings; the choice is kept, and while that microphone is unplugged the system's default records instead
- 2026-10-27 Semantic search puts the right code first far more often: the active model reads the index's first 30 results against the query and reorders them, at the cost of a few seconds a search
- 2026-10-27 In Agent mode rarely used tools (move, blame, the terminal reader, the board) and every new one wait behind `toolSearch` instead of filling each request; the agent finds and uses them when a task needs them
- 2026-10-26 Turn on MongoDB in the Catalog to get a MongoDB page: save connections — the connection string sealed on this computer as the API keys are — and browse their databases and collections, several open at once in tabs that wait as they were while you are elsewhere in the app, find documents with a filter, projection and sort written as in mongosh — brackets and quotes closing themselves, the documents' fields and the query operators suggested as you type and taken with Tab, examples a click away, the last ten queries run in a collection kept behind a clock, with when they ran, to run again — a page at a time, each going on where the last stopped, the total counted only when asked — and read them as in Compass — a field to a line with its type, objects and arrays folded until opened, any value copied or a long one shown whole, fields changed in place with a double-click and saved together, a field or an array item added with a + on the object or array it goes in, a field put into the filter as equal or not equal with its + or −, edit, clone, insert — a new one starting with an _id made as Compass does — and delete them, run aggregations, and list, create and drop indexes
- 2026-10-26 The agent can fork a helper from the conversation itself rather than a written brief; it starts from the same cached request, only reads, and answers like any other helper
- 2026-10-26 A helper agent's answer comes back with every file and line it cites checked: places that are not there are named under it, with the files it read
- 2026-10-26 After a non-trivial change the agent offers a review or a commit as buttons under its answer; a press starts a review subagent whose findings the agent then fixes or dismisses, or sends the request to commit — nothing runs before it
- 2026-10-26 `/review` runs as a subagent that reads only the diff and the repository, not the chat in which the code was written; its report is a card with Fix on each finding, and `/review send-result-to-agent` hands the findings to the agent instead
- 2026-10-26 Helper agents list as one line each — what they were asked and the tool they are calling now; a click opens the whole brief, what it cost, every tool called and the answer
- 2026-10-26 The Terminal pane closes from an × at the end of its tab strip; the shells keep running
- 2026-10-26 In Agent mode Overview and Terminal open one under the other, as one panel, while every other pane — Changes, Plan, Files, MCP and the rest — takes the column alone and replaces the one open before it
- 2026-10-26 Settings → Usage lists the nine busiest projects and the nine most called tools, not three
- 2026-10-26 The strip over the message box no longer shows lines added and removed; the Overview and the Changes pane still do
- 2026-10-26 The agent's Overview, and a chat's context meter in Chat mode, show how many tokens the whole session has spent — every model call of the chat, its helpers, title, knowledge-base checks and summaries included
- 2026-10-25 The Chat assistant searches and reads the knowledge base while it is on in the Catalog, and asks it who provides and consumes a topic or an endpoint — answering from what agents wrote about your repositories, without writing to it
- 2026-10-25 Catalog, Meetings and Artifacts open what you pick in a sheet over the page, as Knowledge does, and Escape or a click outside it closes it
- 2026-10-24 The sidebar keeps the Agent and Chat modes in a group of their own and the pages under Workspace, and shows New chat's key while the pointer is on it
- 2026-10-24 A Knowledge page shows the knowledge base as a folder per domain, in it each repository's documents as cards by kind — the title and how the document opens — with a search through every domain: open a document to read it in a sheet laid over the page, its evidence, contracts and aliases folded over the text, move it to another domain or delete it, delete a repository's documents, and rename, describe or merge domains
- 2026-10-24 The agent asks the knowledge base who provides and who consumes a topic, an endpoint, a table or a bucket, across every repository and domain written down
- 2026-10-24 A knowledge base, turned on in the Catalog: the agent writes documents about the repositories it works in — services, endpoints, topics, tables, algorithms — filed by domain, finds them from any other repository, and is told which of this one's are out of date; /analyze documents the open repository
- 2026-10-24 Board cards read more calmly: a card's buttons show when you point at it, a long note is cut to three lines with Show more under it, a due day is a coloured chip, each column has its colour, and an empty one says what it is for
- 2026-10-24 A Board card can have a due day: pick it in the card's editor, or name a day to the Assistant; an open card shows it in amber on the day and in red once it has passed
- 2026-10-24 Tell the Assistant more about something already on the Board — a date, a detail, a new wording — and it edits that card instead of adding a second one
- 2026-10-23 Drag a card on the Board to a place in its column or into another one, or pick it up with Space from the keyboard and move it with the arrows
- 2026-10-23 Add cards to the Board yourself — Add a card under To do — and edit any card's title and note in place
- 2026-10-23 Overview shows the last request's cache hit as a row of the context window; the cost note and Compact now stay in the ring beside the message box
- 2026-10-22 An Artifacts page in the sidebar lists every meeting and every presented prototype as folders, like a drive: open one to see its notes, documents, transcript, recording or the prototype's files beside the list; rename it, show it in Finder, open it in Meetings or in its chat, delete it, or save any of its files elsewhere; the top says how much they all take and how much the disk has left
- 2026-10-22 A meeting's notes, each document and the transcript fold to their title, which stays in view as the card scrolls by
- 2026-10-22 Meeting notes suggest subjects the call explained at length; one click writes a document on everything said about it, shown beside the notes, written again or deleted
- 2026-10-22 A transcribed call is listed at the time it began, not when its transcription finished
- 2026-10-22 A recording being transcribed says so on its row and can no longer be queued again or deleted
- 2026-10-22 Record is red, not pink, in the dark themes
- 2026-10-21 Play on the Prototype panel shows the page full screen, as a deck's F does; Escape comes back
- 2026-10-21 An open meeting shows how much space its recording takes; the recording's two settings are behind a gear beside Record
- 2026-10-21 A call recorded on the Meetings page tells you from the others by the side the sound came from: what you said into the microphone is one speaker, only the call's side is told apart by voice, and without headphones the call heard back through your microphone stays theirs
- 2026-10-21 A call being recorded follows headphones plugged in or out, or another sound output picked: each side opens again on the new default within a second and goes on in the same file, the moment between silent; on Windows the page says when the microphone is off for desktop apps and opens Settings there, and a pause in the call's sound no longer shifts it against yours
- 2026-10-21 A call recorded on the Meetings page has your microphone's noise reduced before it is transcribed — a drill or hammering next door costs fewer words; the recording itself stays as it was, and Reduce noise on my microphone turns it off
- 2026-10-21 Record a call on the Meetings page: your microphone and the call's sound together (macOS 14.6+ and Windows), with a level meter for each side and Mute for your microphone, a note over the list for a permission macOS has not given yet — Allow asks, Open System Settings goes where a refused one is turned on — and a hint when the call stays silent; the recording waits in the list as Not transcribed until you press Transcribe, or is transcribed as soon as you stop it with Auto-transcribe recordings on
- 2026-10-20 Turn on Voice memory in the Catalog, and a speaker you name on the Meetings page is named by voice in the next meeting; the Voices panel there lists the voices it knows, each forgotten on request
- 2026-10-20 Turn on Meeting notes in the Catalog to get a Meetings page: import a call's recording, sound or video, and get its notes — a title, summary, decisions, action items, open questions — written by the model from a transcript with speakers and times, recognized on this computer. Name a speaker and the transcript and notes follow; play the recording from any turn to hear who it is; a call too long for the model's window is read part by part. Each meeting keeps its own 16 kHz copy of the sound (about 115 MB an hour), and the installers are about 190 MB larger for the speech models
- 2026-10-20 In a Prototype chat, attach your own pictures or add them in the Assets drawer under the preview: they are kept in the chat's folder, the model puts them on the page by name, and "Save as" carries them inside the file
- 2026-10-20 A page in the Preview panel can go full screen in the app on macOS, as a presentation does on F
- 2026-10-19 In a Prototype chat, point at an element in the Preview panel to ask for a change to it alone: it waits over the message box and goes to the model with your message
- 2026-10-19 The Preview panel stands beside the chat as wide as the file viewer, and expands over the chat from its header
- 2026-10-19 A Prototype chat's page can be saved as one HTML file from the Preview panel: the libraries go inside it, so it opens in any browser, from disk, with no network
- 2026-10-19 A chat in Chat mode can be rewound to before a message, as the agent's can: the messages from there on go, the message comes back to the box, and in a Prototype chat the files its model changed since are put back
- 2026-10-19 A Prototype chat's page can be put back to an earlier version from the Preview panel; it becomes a new version, the ones after it stay, and changes not yet presented are kept as a version first
- 2026-10-19 Add the Prototype role in Chat: the model builds a page — a React site, an HTML slide deck — in the chat's own folder and shows it in a Preview panel beside the chat; each page it presents is kept as a version to open again from its card
- 2026-10-19 A Mermaid diagram in the chat appears at once and takes the colours of whichever theme is chosen, not just light or dark: it is drawn by Pele, a fraction of Mermaid's size

## v0.10.0 — 2026-10-19

- 2026-10-16 Compact now waits for the turn to end, including one paused for approval, instead of folding history the turn then writes over
- 2026-10-16 Overview and Terminal open without a heading and close button of their own: their buttons in the chat header, ⌘1 and ⌃` show and hide them
- 2026-10-16 MCP servers' status in Overview and the MCP pane changes as they start, fail or stop, without reopening the pane
- 2026-10-16 Add the Overview pane, from the button right of Terminal's or ⌘1: the context window, the MCP servers that are on, the processes and helper agents running in the background, and the branch with its lines changed
- 2026-10-16 Changes no longer has its own button in the chat header; it opens from the … menu, ⌘2 or the +/− count by the branch; the other panes' keys move one up
- 2026-10-16 Add DeepSeek search to the Catalog's features: turned on, the agent and the Assistant get deepseekSearch and deepseekFetch, DeepSeek's own web search and page reader, paid from the DeepSeek account in Settings → Models
- 2026-10-16 Add Provider balance to the Catalog's features: turned on, the strip above the message box shows what is left on a DeepSeek account and reads it again after each answer
- 2026-10-16 A new message drops the checklist items the agent's last answer left open, so the next task doesn't queue behind a stale one; a plan handed over from Plan mode keeps its checklist
- 2026-10-16 The branch in the chat header changes as soon as the agent switches it, not when its turn ends
- 2026-10-16 The agent's checklist shows above "Working…" while it works, three tasks at a time, scrolling to keep the current one in the middle — no more strip under the header
- 2026-10-16 A new provider can be picked from a list of 210 known ones (from models.dev, the list OpenCode uses), which fills its name, protocol and base URL
- 2026-10-16 A project in the folder menu can be dropped from the list, its worktrees with it — the folders themselves and their chats stay where they are
- 2026-10-15 The index badge no longer stays on "Indexing…" after a folder's first sync ends while the window is still starting up
- 2026-10-15 When saved API keys cannot be read — the machine's key out of reach, a damaged file — Settings and the chat say so, instead of showing "no key" and failing with the provider's 401; saving the key again fixes it
- 2026-10-15 Web search that is on but cannot start — a SearXNG address that is not one, unreadable keys — stops the turn with the reason and where to fix it, instead of the model quietly answering that it cannot search
- 2026-10-15 A Markdown file opened in its own viewer window can only read that file and its text size: the app's other commands — writing files, the terminal, starting a turn — are refused there
- 2026-10-15 A setting changed while the agent is working — a toggle in Settings while a turn pins its model — is no longer lost or refused, and two saves at once no longer fail with "could not replace"
- 2026-10-15 The window no longer stalls while the chat list, a long chat, the tool log, Usage or the provider settings load, or while the context meter asks a provider without a pinned model for its models
- 2026-10-15 Typing in Japanese, Chinese or Korean: Enter that picks a word no longer sends the message or takes what is in a field, anywhere in the app; ⌘/Ctrl+Enter no longer sends in the agent's box either
- 2026-10-15 An approval card whose preview could not be worked out says why, instead of showing the call without its diff
- 2026-10-14 Every tool call in the chat opens: a saved memory, a folder made or a file moved shows what it was about in full, and Memory, Search, Plan, Explore and Board calls have their own icons
- 2026-10-14 Your messages in the chat keep the line breaks you typed, and a long link wraps instead of running past the edge of the window
- 2026-10-14 The Catalog lists the app's own features beside what it installs: turn the Board on there — it is off until you do — and the model gets its tool in the Assistant chat and in Agent, Plan and Ask, and its page appears in the sidebar; turned off, both go and the cards stay until you delete them
- 2026-10-13 Ask the Assistant to remind you of something and it puts a card on the new Board page in the sidebar: To do, Doing and Done, moved by the model or by you, removed from any column; Done keeps the last five and older ones go to an archive under the columns. Chats are told today's date and weekday

## v0.9.0 — 2026-10-13

- 2026-10-13 An entry installed from the Catalog updates from its panel when the catalog has a newer version: a dialog shows each file's diff against what is there now, warns when that writes over a change made here, and a server keeps its tokens
- 2026-10-13 Hooks install from the Catalog page too: a dialog lists each one's event, matcher and command before it goes into hooks.json; Remove takes out only the hooks it added, and leaves any you changed since
- 2026-10-12 MCP servers install from the Catalog page too: a dialog shows the whole entry — the command it runs or the address it sends to — and asks for the tokens it needs; Remove takes the server back out of mcp.json
- 2026-10-12 The open chat's name shows in the window's title bar in place of the app's
- 2026-10-12 Skills, commands and Kubernetes runbooks install from the Catalog page with one click and come off with Remove; a card opens a panel on the right with what it installs, where, and its text
- 2026-10-12 A Catalog page in the sidebar, under Agent and Chat, lists the skills, commands, runbooks, MCP servers and hooks published to the app's catalog on GitHub as cards, by kind, with tabs, search and Refresh; without the network it shows the copy kept from last time. Installing from it comes next
- 2026-10-12 In the IDE layout the file editor shows what changed since git in the text, as Cursor does: added lines in green, removed ones in red between them, and an Undo on each change that puts it back
- 2026-10-12 A selection in the file editor is one colour throughout: the cursor's line is no longer lit grey over the part of it that is selected
- 2026-10-12 The sidebar's show/hide button sits beside the traffic lights (at the window's left edge in full screen), Agent and Chat are a list of modes, menus stand out from the sidebar, and the chat fades out above the message box instead of cutting a line
- 2026-10-12 A new chat shows a pixel-art Kibo: coral in Agent mode, blue in Chat mode
- 2026-10-12 With a light or dark theme picked rather than the system's, the window's edge follows it: a light theme on a dark Mac no longer has a black outline
- 2026-10-12 A macOS-style window: the chat's buttons sit in the title bar, panels meet edge to edge, the sidebar has its own tone, and Agent and Chat share one rounded message box
- 2026-10-11 Pick the shell on Windows in Settings → Agent: cmd, PowerShell 5, PowerShell 7 or Git Bash, for the agent's commands, hooks and the terminal tab; Git Bash is used when installed until another is picked
- 2026-10-11 On Windows, `runCommand` output in Russian and other non-English text reads correctly instead of mojibake, files written by `cmd` are UTF-8, quoted arguments reach `cmd` as written, and no console window flashes up per command
- 2026-10-11 On Windows the terminal tab, commands, background processes and MCP servers start in the open folder; `cmd.exe` used to say it cannot use a UNC path and open in `C:\Windows`
- 2026-10-10 See your usage in Settings → Usage: the last half year as a GitHub-style heatmap, and for all time, 30 or 7 days your tokens, sessions, prompts and tool calls, streaks and the busiest day, your models, peak hours, top projects and top tools; a new agent chat shows the last 14 days as a strip once anything is counted. Every request to the model counts, chat titles, commit messages and summaries included

## v0.8.0 — 2026-10-09

- 2026-10-09 Markdown tables keep their columns' alignment and skip an empty header row (as Confluence exports them); an image that cannot load shows its name instead of a gap; paragraphs inside a list item stay apart
- 2026-10-09 Markdown files open with the app in a light window of their own, one per file, framed like the app: pick Kibo Agent in Finder or Explorer's "Open With" (or make it the default for .md); the file shows in the app's theme, as wide as the window, with its own text size, kept for the next file (the buttons in its title bar, or ⌘+ ⌘− ⌘0), without opening a folder, and the main window stays closed until you ask for it (the Dock icon on macOS); on macOS, with Kibo Agent as their app, Markdown files show its icon in Finder
- 2026-10-09 Web search works without a key, in a chat and for the agent in a folder: Settings → Web search picks Off, SearXNG (your own instance, at the address you give — `http://localhost:8080/` by default) or Tavily for each of Chat and Agent — Tavily in both, say, or only in chats; the agent's is off until you choose, and turning a search off keeps a saved Tavily key; each result starts with the engine's snippet and goes on with the parts of the page about the question, read in the app; the model can also open a page from the results, a link on a page it read, or an address you gave, whole or the parts about a question
- 2026-10-08 A Mermaid diagram the model writes — flowchart, sequence, ER, state — is drawn as a diagram in the chat once its block is complete, in the light or dark theme, with a button to see its code; a click opens it the whole window over, zoomed and dragged like a PlantUML one; one Mermaid cannot read stays code and says why
- 2026-10-08 A new assistant chat suggests from 60 questions instead of 30 — architecture, more Spring, and systems analysis (user stories, NFRs, BPMN, sequence and ER diagrams) join the banking and API design ones
- 2026-10-08 The Account menu switches between the light and dark theme in one click; each side keeps the palette picked in Settings
- 2026-10-08 A new chat greets you differently each time, and by the time of day — "Good morning", "Up late?" — instead of always "How can I help?"
- 2026-10-08 A new Kubernetes chat says what it can do — read the cluster, and with Changes on, change it — and suggests questions about the cluster (a restarting pod, an OOMKilled one, the last rollout) instead of the assistant's Spring ones
- 2026-10-08 The app's own notes in a chat — a cache miss, history compacted, a turn stopped at its limit — are aligned to the left with the rest of the conversation instead of centred
- 2026-10-08 An agent turn runs up to 100 rounds and a budget of 500 by default (was 60 and 250), so long work such as documenting a repository finishes instead of stopping halfway; a limit you set in Settings → Agent is kept
- 2026-10-08 While the agent thinks or works, its line in the chat shows only the shimmering step it is on, without a spinning circle beside it
- 2026-10-08 The agent remembers between conversations: it saves a fact about the folder or your setup with `remember` (on its own, or when you say "remember that…"), each note checked by the model for planted instructions before it is kept, and every later chat in that folder starts with them — they are listed under Rules as `Memory`, where you switch them off or open the file to prune
- 2026-10-08 The agent is no longer told how approval works: Kibo decides when a call needs you, and only a refusal tells the agent what to do next. The plan is the plan of work, the checklist a short outline the agent checks its own work against
- 2026-10-08 The agent answers and thinks more briefly — about a sixth fewer output tokens on the agent bench, with the same tasks solved
- 2026-10-08 A model answer that goes silent for 5 minutes no longer hangs the turn — sent again if nothing had arrived yet, otherwise the turn ends with an error
- 2026-10-08 A new chat is named by the active model from its first message — a few hundred tokens, once per chat; when the request fails the chat keeps its first message as its name
- 2026-10-08 A plan the agent writes no longer opens the Plan tab on its own — it is there when you open the tab, and the chat stays in front
- 2026-10-07 Cyrillic and other non-Latin output of a command or a background process no longer turns into `��` where a read cut a letter in two, so the agent stops copying broken characters into files
- 2026-10-07 About Kibo Agent shows the running version and opens the download page; every push to main is published as the `nightly` pre-release
- 2026-10-07 The agent thinks in English whatever language it answers in, finds which files use a name in one search, edits files that mix line endings and takes a full path inside the project; a Kubernetes chat knows whether its tab is on Read only or Changes, and says plainly when the cluster refused a read, could not be reached, or will not run a probe in a pod

## v0.7.0 — 2026-10-07

- 2026-10-07 On Windows the window has no black frame round it any more, and its minimize, maximize and close buttons are Windows' own, on the right
- 2026-10-07 Paste or drop a screenshot or photo into the message box, in the agent or in Chat, and a model that sees pictures looks at it — PNG and JPEG, cleaned of their metadata (location, camera, anything hidden in the file) before they leave the computer; turn pictures on per provider in Settings → Models
- 2026-10-06 Stop ends a command the agent is waiting on at once, with everything it started, and its card says "stopped" — before, the turn went on until the command finished or reached its timeout
- 2026-10-06 A message written while the agent waits on a long command — a build, a test run — is answered right away: the command goes on in the background and the agent comes back to it, instead of the message waiting until the command ends

## v0.6.0 — 2026-10-06

- 2026-10-06 An MCP server that exits while starting or during a call is reported as exited within a second or so, not after its timeout, even when something it started keeps its output open
- 2026-10-06 Source listings in AsciiDoc are coloured by their language, and the IDE layout keeps the tree and the file a little narrower before hiding them
- 2026-10-06 A right click no longer offers the browser's Reload and Inspect Element; fields, the editor and selected text keep Cut, Copy and Paste
- 2026-10-06 Open a PlantUML diagram the whole window over with a click, to zoom (buttons, Fit, 100%) and drag about
- 2026-10-06 See a PlantUML file (`.puml`, `.plantuml`, `.pu`, `.iuml`, `.wsd`) drawn, under Preview — in the IDE layout it opens that way
- 2026-10-06 See PlantUML diagrams in AsciiDoc files — `[plantuml]` blocks, includes in them and `plantuml::file.puml[]`, drawn on this machine
- 2026-10-05 Read AsciiDoc files as they render, includes put in — in the IDE layout they open that way, File to edit
- 2026-10-05 Find and replace in a file in the IDE layout (⌘F, ⌘G and ⇧⌘G for the next and previous match), and edits are saved when the window closes — its button, ⌘W or ⌘Q; one that cannot be saved keeps the window open once, on its tab
- 2026-10-05 Highlight code in the IDE layout's editor — Java, Kotlin, YAML, XML, SQL, JSON, shell and the rest CodeMirror knows by the file's name, each language loaded the first time a file of it opens
- 2026-10-05 Edit files in the IDE layout, with AsciiDoc and Markdown highlighted: a change is saved 3 seconds after you stop typing, when you click away, switch or close the tab, or press ⌘S — only when there is one; a tab with unsaved changes is marked, and when the agent changes the file you are editing you choose to load its version or keep yours
- 2026-10-05 In the IDE layout the chat list is a menu in the chat header, with New chat on top, and Settings is in its "⋮" menu; the sidebar leaves the room to the file
- 2026-10-05 Add an IDE layout (⇧⌘D, or the code button in the chat header): the file tree on the left, the open file in the middle, the chat on the right; other panels take the tree's place and Terminal opens under the file, and leaving it puts back the panels that were open before; each layout keeps its own open files; AsciiDoc files (`.adoc`) are highlighted

## v0.5.0-alfa — 2026-10-05

- 2026-10-05 A rewind can keep a summary of what was tried after the message — "Rewind with a summary" — so the next attempt knows what did not work and why, while the files still go back
- 2026-10-05 A folder with skills or `/` commands of its own asks once whether to trust it, and loads them only if you do; `/trust` asks again. `AGENTS.md` and `CLAUDE.md` are read either way
- 2026-10-05 When a request sends the prompt again at full price instead of reading it from the provider's cache, a line in the chat says how much and why, when the cause was seen: a pause past the cache's life or a model switch
- 2026-10-04 The agent reads several files in one call — one Read row lists them and opens on each under its own header — instead of a shell loop over `cat` that needed a re-read before every edit
- 2026-10-04 The MCP tab lists the servers switched on first and the ones switched off after them, in grey, as the skills tab does; the window title stands in the middle of the bar
- 2026-10-02 The `/` menu offers the MCP servers' prompts without a first turn or a visit to the MCP tab: opening it starts the servers not running yet, and "Loading MCP prompts…" stands under the commands until their prompts arrive
- 2026-10-02 A message sent to the agent mid-turn waits above the message box until the agent reads it, and can be taken back into the box until then; one the turn never read comes back to the box when the turn ends

## v0.4.0-alfa — 2026-10-02

- 2026-10-02 Code search shows the one documentation passage that outranks all the code, fifth, even when the model did not ask for documentation; the identifiers the model gives in `fts` are searched beside the words of its question instead of replacing them
- 2026-10-01 An MCP server can be marked to keep its results (Its results → Kept, `keepResults` in mcp.json) — for templates and rules the model follows, which are then never cleared to save context
- 2026-10-01 The agent is told to keep the facts a long task needs in its plan, and a plan written during a turn stays in every request after it, however full the context gets
- 2026-10-01 The agent can close or cancel several checklist items in one step
- 2026-10-01 A long turn folds its own history when the request reaches 90% of the context window, keeping the latest quarter of the window word for word, instead of waiting for the provider to refuse; the summary is written from the full text of what is folded
- 2026-10-01 Old tool results are cleared only once a request fills 85% of the model's context window, not at a fixed 60k — a long task no longer reads the same files over and over
- 2026-10-01 Beside Working… and the speed, how many tokens the turn has spent so far — 553, 1.2k, 48k
- 2026-10-01 The context meter fills while the agent works, round by round, instead of only after the turn ends
- 2026-10-01 The checklist item the agent is working on shows in a strip under the chat's header, with how many are done; clicking it opens the Plan tab
- 2026-10-01 The Plan tab opens with the agent's plan as soon as it is written, while the turn is still carrying it out, instead of after the turn ends
- 2026-10-01 A turn that runs into its limits keeps its work: "continue" goes on from where it stopped instead of starting the task over
- 2026-10-01 Set how many rounds and how much tool budget one agent turn may spend, in Settings → Agent
- 2026-10-01 In the / menu, Enter puts a command that takes arguments in the box for you to type them, instead of running it without; a line under the menu says what Enter and Tab do with the highlighted command
- 2026-10-01 Typing a / command shows the arguments it still wants in grey after the text, `/compare <old> <new> [focus]`, each one going as you type it
- 2026-10-01 Your own / commands take arguments one by one, as in Claude Code: `$0`, `$1` or `$ARGUMENTS[N]` for each (quotes keep words together), names from `arguments` in the frontmatter as `$name`, and `\$1` for a literal `$1`; what no placeholder takes arrives at the end as `ARGUMENTS: …`
- 2026-10-01 Switch single MCP tools off in the MCP tab, and set a server's tools to be found with `toolSearch` instead of declared in every request (`"exposure": "deferred"`, per tool with `toolExposure` and `*` patterns); a very large MCP result reaches the model with its middle cut and is saved whole for it to read
- 2026-09-30 See the provider's output speed in tokens per second beside Working, live while it streams, and the session's average beside Worked for

## v0.3.1-alfa — 2026-09-30

- 2026-09-30 Settings → Web search shows how many Tavily credits the key has used this billing cycle and how many are left, and says when Tavily refuses the key; without a key, a chat's model says it cannot search and where to add one, instead of writing out a search call as text

## v0.3.0-alfa — 2026-09-30

- 2026-09-30 In Chat mode the model can search the web with a Tavily key, added in Settings → Web search; each search shows in the chat

- 2026-09-30 An MCP server can ask you something in the middle of a call — a form or a page to open — and the call goes on with your answer

- 2026-09-30 The prompts of running MCP servers are commands in the / menu, as /server:prompt

- 2026-09-30 A tool its MCP server marks destructive asks before every call, even under Always allow; the MCP tab shows what each server says about its tools

- 2026-09-30 An MCP server's instructions reach the model, and the MCP tab shows what the server tells it

- 2026-09-30 An MCP server that changes its tools offers the new ones from the next message, without a restart

- 2026-09-30 MCP servers that speak the 2026-07-28 revision of the protocol connect; older ones work as before

- 2026-09-30 The Skills panel lists the skills that are on first and the ones switched off after them, in grey

- 2026-09-30 Settings → Skills: a folder opens under its row to show the skills it gave, with the hidden and switched-off ones marked

- 2026-09-30 The Kubernetes role no longer sends a password it reads in a ConfigMap or a log line to the model — the value after a key named like a credential, and the password in a URL, are hidden; a change that destroys data for good — deleting a claim whose volume goes with it, scaling down or deleting a StatefulSet that deletes its claims — is refused until you have told the chat that losing it is acceptable

- 2026-09-30 Settings → Kubernetes is three tabs — Kubeconfigs, Runbooks, Changes — and a runbook opens under its row to be read

- 2026-09-30 The chat list scrolls by itself, so the account row and the first-steps card stay on screen however many chats there are; a Chat mode conversation wears its role's sign in the list

- 2026-09-30 The Kubernetes role follows runbooks: seven built in — crash loops, image pulls, Pending, OOMKilled, failing probes, requests that do not arrive, and a Spring Boot application — and your own from `~/.kibo/runbooks/kubernetes`, which replace a built-in one of the same name; Settings → Kubernetes lists them

- 2026-09-30 The Kubernetes role checks from inside a pod whether it reaches a URL, a port or a name — resolved, open, the HTTP status, refused or timed out — without reading the response and without running anything else in the pod

- 2026-09-30 The Kubernetes role waits for a rollout instead of asking again and again: after a restart, a rollback, an apply or a scale it says when the pods are up — or that the rollout is stuck or not done in time, and why

- 2026-09-30 Mark a kubeconfig as production in Settings → Kubernetes: every change to its clusters then asks even for a tool you always allow, and the card says PRODUCTION first; a change's card also names what will put it back by itself — an autoscaler, Argo CD or Flux, Helm, an owner

- 2026-09-30 The Kubernetes role can apply a manifest and delete an object in the chat's namespace: the card shows each object's diff before you agree, a deleted PersistentVolumeClaim says when its data goes with it, and undo takes away what an apply created, restores what it changed and recreates what was deleted

- 2026-09-30 The Kubernetes role can suspend and resume a CronJob or Job, restart a Deployment, StatefulSet or DaemonSet, and roll a Deployment back to an earlier revision — each on a card that shows what changes (for a rollback, the revisions and images) and says when it cannot be undone

- 2026-09-30 Undo a change Kibo made to a cluster: ask the Kubernetes chat to undo it and the object is put back from its backup, for 30 days, on a card you approve — never over what someone else changed since; Settings → Kubernetes → Changes lists the changes and their ids

- 2026-09-30 Let a Kubernetes chat change the cluster: switch its tab from Read only to Changes and the model can scale a Deployment, StatefulSet or ReplicaSet in the chat's namespace — each change asks on a card that names the cluster and shows the replicas before and after, and the object is backed up first

- 2026-09-29 Ask the Kubernetes role why something is failing and it diagnoses it in one step: the workload's status, what is wrong with each pod, the events of it and its ReplicaSets, and the log of the crash from before its last restart — or, for a pending pod, what it asked for and which volume claim waits

- 2026-09-29 A chat keeps the role it started with: the role is picked before the first message and fixed after it
- 2026-09-29 Chat mode shows the context meter beside the send button, as the agent does: how full the model's window is, what it is spent on, what the last request cost, and "Compact now" — and folds the older part of a long chat on its own before the next message
- 2026-09-29 The Kubernetes role reads your cluster itself: lists as `kubectl get` tables (with any fields as extra columns), objects as YAML without the noise, events, logs of a pod or of every pod of a Deployment merged by time, CPU and memory, and who set each field — only in the chat's pinned cluster, never changing it, and never seeing a Secret's values

- 2026-09-29 Pin each Kubernetes chat to a kubeconfig, a context and a namespace on its tab — namespaces come from the kubeconfig, from the cluster when you may list them, or typed; the model is told the cluster's version, what your kubeconfig may do there, or that the cluster did not answer and why
- 2026-09-29 Chat mode draws its conversation as the agent's chat does — turns under the role's name, thinking rows, Copy — and a role's tool calls, with their approval cards, will show there; chats saved before still open
- 2026-09-28 Copy a message or an answer in Chat mode with the Copy button under it, shown on hover as in the agent's chat
- 2026-09-28 Add your kubeconfig files in Settings → Kubernetes and pick one on the Kubernetes role's tab in Chat mode: the commands the model gives name that file; with none set up, it says where to add one
- 2026-09-28 Chat mode's empty chat shows the role's icon in a thought cloud over Kibo, and the role's tab carries the same icon
- 2026-09-28 Pick the Kubernetes role in Chat mode: the model answers as a Kubernetes engineer — manifests, Helm, why a pod fails — asks for the kubectl output it needs and marks commands that change the cluster
- 2026-09-28 Scroll up to read while an answer is still arriving: the thread no longer drags you back to the end, in the agent and in Chat mode; scrolling back down follows it again
- 2026-09-28 Save an API key without a keychain prompt: keys are kept in ~/.kibo, readable only by your account, and Settings → Provider can move them into the system keychain and back
- 2026-09-28 Stop a request while the model has not answered yet: the Stop button now works within a moment in both the agent and Chat mode, even before the first word arrives
- 2026-09-28 An MCP server that refuses with HTTP 405 now says why: an address ending in /sse is the old SSE transport, and names the Streamable HTTP address to use instead
- 2026-09-28 Add a Chat mode, switched in the sidebar: a plain conversation with the model, with no folder, files or tools; its chats are saved and listed in the sidebar, the role is picked on a tab above its message box, the model and the thinking level in the box; the model's thinking is shown folded above each answer

## v0.2.0-alfa — 2026-09-28

- 2026-09-27 /review has an ordinary turn's budget, 60 rounds, and is asked to wrap up with a fifth of it left, not after 10 rounds
- 2026-09-27 Helpers the agent asks for one after another in a reply run at the same time, up to four at once
- 2026-09-27 An explore row in the chat, unfolded, has Show in Agents to open that run in the Agents tab; / commands such as /init now also ask for replies in the language chosen in Settings
- 2026-09-27 With a reply language chosen in Settings, a long /review no longer drifts into another language: the app's own notes to the agent repeat it
- 2026-09-27 See every helper agent in Terminal → Agents: its question, steps, tokens spent and answer, with Stop for one still running — the agent carries on without it; the explore card shows the tokens too
- 2026-09-27 The agent can hand a research question to a read-only helper (`explore`): the helper searches and reads in a context of its own, its steps show on the call's card, and only its answer comes back into the chat
- 2026-09-27 A new chat shows up in the sidebar as soon as its first message or /review is sent, not when the agent finishes
- 2026-09-27 Pick the language the agent answers in — Auto, English or Russian — in Settings → Language; it covers chat answers, plans and /review
- 2026-09-27 A chat with a turn under way is no longer left behind unsaved by New chat or another chat: it says to stop the turn first
- 2026-09-27 Type /review to have the agent review your uncommitted changes: it reads the code it needs and runs checks, but changes no files; each finding shows as a card on the line it is about, with Fix to have the agent fix it, and a review that runs long is asked to wrap up
- 2026-09-27 Rewind a chat to before one of your messages: the files the agent changed since go back to how they were — never over a change made after it — and the message returns to the box to change and send again
- 2026-09-27 See how many background processes are still running beside "Working…" and "Worked for"; a click opens the newest in the Terminal tab
- 2026-09-27 A command the agent runs is no longer killed at its timeout: it goes on as a background process, shown in the Terminal tab, and the agent reads it from there instead of running it again
- 2026-09-26 The agent ends a reply with a concrete question offering the next step when there is an obvious one; each finished turn and the message you sent after it are kept locally in chats.db, to train the upcoming next-message suggestions
- 2026-09-26 Press ⌥Enter (Alt+Enter) while the agent works to queue a message as the next turn; it is sent once the turn finishes, and a stopped or failed turn puts it back in the message box
- 2026-09-26 An agent that repeats the same call to the same result, or fails the same way three rounds running, is told once to change course, and the chat shows that it was
- 2026-09-26 Hear a sound when the agent finishes or fails, and get a system notification when Kibo is in the background — finished, failed or waiting for your approval; each sound and each notification is switched on its own in Settings → Notifications
- 2026-09-26 Commits the agent makes carry a Co-authored-by: Kibo trailer
- 2026-09-26 A / command shows in the chat as you typed it, and names the chat that way, while the agent gets the full prompt behind it
- 2026-09-26 Run /init to have the agent write AGENTS.md and CLAUDE.md for the open repository, or propose edits to the ones it already has
- 2026-09-26 Write your own / commands as Markdown files in .kibo/commands of the project or of ~/.kibo; $ARGUMENTS takes what is typed after the name
- 2026-09-26 Press ⌘L to jump to the message box; a new chat, from ⌘N or the button, puts the cursor there too
- 2026-09-26 A compacted chat keeps the name of its first message instead of being renamed after its summary; chats already renamed get their name back
- 2026-09-26 See history compaction in the chat as a card: under way while the summary is made, then how many messages it folded or that it gave up
- 2026-09-26 Type / in the message box for commands: /compact folds older history, /fork continues in a copy of the chat
- 2026-09-26 See in the context window panel what project rules, skills and MCP servers take, each on its own row
- 2026-09-26 See what share of the last request came from the provider's prompt cache in the context window panel
