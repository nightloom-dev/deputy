# Post and entry

For H-17. Drafts are in English (A-47, Q-11). Fill in the text in `[brackets]`. A person sends them.

## Description for the entry

> Deputy is an agent on a Fly.io Sprite that stands in for us while Claude Code works overnight. It blocks changes we have
> refused before, quoting the refusal, and answers Claude's questions from our past decisions. In the morning we can redo a
> decision from the point where it was made, in a forked Sprite with its own database.

Shorter, if the field is small:

> Deputy stands in for us while Claude Code works overnight: it blocks what we've refused before, answers from our past
> decisions, and lets us redo a decision in a forked Sprite.

## Post

X, up to 280 characters including the link; attach the 20-second video as a file:

> Claude Code works while we're away. Our deputy says no for us.
>
> Claude adds a check to every push. Deputy quotes us: "move verify to CI entirely, so it doesn't heat up the laptop
> locally". So it goes to CI.
>
> Disagree? Redo it in a forked @flydotio Sprite.
>
> [demo link]

The refusal is in the published night (31 December, 16:17): cards d-3c54602b0c01 and d-10cc604eb520, then Claude writes
`.github/workflows/dependencies.yml`. If the final video shows no prepared fork, replace the last line: the tag
`@flydotio` must stay.

LinkedIn, Bluesky or Reddit if X does not fit (Bluesky limits to 300 characters: take the text above). For the
one-minute video:

> We let Claude Code work overnight. The problem was never the questions it asked, it was the decisions it didn't ask about.
>
> So we built Deputy for Hack-mas by @flydotio. It runs on its own Sprite, next to the one Claude works on. When Claude
> tries to add a service, change the schema or delete code, Deputy pauses it and checks our past decisions. If we've refused
> that before, Claude gets a no with our own words attached. Commands it knows can't be undone, like `git push`, wait for us.
>
> In the morning we read one page. If we disagree, we press Redo: the Sprite is forked from the checkpoint taken at that
> decision, and both versions run side by side, each with its own database.
>
> The fork in the video was prepared in advance.
>
> Demo: [link] Code: [link]

The tag is mandatory: `@flydotio`. Where Fly.io has another handle, mention it and still write `@flydotio` as text.

## Form fields

The fields of the previous hackathon (hackathon §7). Check the new form before sending.

| Field | What to write |
| --- | --- |
| Name, email, Fly.io account email | your own, do not record in the repository |
| Agent name | Deputy |
| What it does | the description above |
| Connectors | Claude: the model matches an action to past decisions, and Claude Code runs on it too. No model key on either Sprite |
| Code | [repository link] |
| Demo | [public page address] |
| Post | [link] |
| Comment to the contest judges | the text below |

> Start with the public page: you can run one of five prepared calls there without signing in.
> The model matches an action to past decisions; plain code picks the verdict, and a failed check never turns into a yes.
> Deputy guards against choices we wouldn't make, not against a malicious agent.
> The README compares four modes, including the results that don't favor Deputy.

TODO: once a night is published, add "and read the log of a real night" to the first sentence.

## Before sending

1. Is every statement true on the day of submission. If `/try` did not make it, remove the phrase about five prepared
   calls. If no night is published, drop the phrase about its log. If the redo failed on the stand (H-11), remove it
   from the description, post and video.
2. Rules reread: deadline, country restrictions (hackathon §2). There may be several entries, one per project.
3. The repository, demo, video and post open in incognito.
4. `git log` has no code before 26 December.
5. Order: video → post → entry with a link to the post.
