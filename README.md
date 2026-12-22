# Account Quotas

A Hermes desktop plugin that shows, for every AI account your local agents use, how much quota is left.

![Illustration with invented data](docs/illustration.png)

The image is an illustration drawn from the plugin's layout with invented data, not a capture of the app.

## What it shows

- One chip per account with the lowest percentage left across its account-wide limits, or "Limit" when
  the limit is reached.
- On click, a panel with each limit, its reset time, model-only limits, and which agents run on the
  account or can use it.
- For Claude accounts, also the plan and, once you turn on "Show emails", the address and organisation
  (see "Claude account names").

Chips appear in the bottom status bar (default) or under the chat input. Choose in the panel under
"Display", or in Settings, Plugins, Account Quotas. The redesigned interface shows the status bar only
in Advanced mode; "under the chat input" does not depend on it.

A value Hermes does not report is left out, never estimated.

## Install

    hermes plugins install dvmrmc/hermes-account-quotas --enable

Then switch the plugin on in Capabilities, Plugins: the desktop half stays off until you do. The
backend must be enabled for the default profile. While this repository is private, installing needs
git access to it. The install command has not been tested.

## Claude account names

Without the backend, accounts are numbered. Names need "Show emails" to be on, and:

- the Claude Subscription DirectSDK model provider plugin
  (`claude-subscription-directsdk-experimental`, from
  [NousResearch/hermes-official-plugins](https://github.com/NousResearch/hermes-official-plugins)), and
- a login that records its Claude config folder (`login_dir`) in Hermes' credential pool.

An agent with several logins is used for naming only if all of them have the same address. A chip uses
the part of the address before the `@`; if two accounts would get the same one, both are numbered.

## Privacy

Email addresses and organisation names are hidden by default: they read "Hidden" and the chips are
numbered ("Claude 1", "Claude 2"). Turn on **Show emails** (in the panel or in Settings) to see them;
the chips then use the part of the address before the `@`. The choice is remembered; turn it off again
before sharing your screen. It changes only what is drawn: the app still receives the values from the
backend. Agent names and plan names are always visible.

### What it reads

The desktop part asks the Hermes gateway for:

- `profiles.list`: each agent's `name`, `display_name` and title (`ui_meta`).
- `model.options`, once per agent: for each provider `slug`, `name`, `authenticated`,
  `is_user_defined`, `is_current`, `usage` (windows and last known windows), `plan_usage` (plan and
  gauges) and `limit`. The rest of the response is ignored.

It refreshes about every two minutes (every few seconds, a few times, while first readings load).
Asking `model.options` can make Hermes itself fetch usage from your providers.

The backend (`GET /api/plugins/account-quotas/logins`) reads:

| File | What is taken |
|---|---|
| `auth.json` in the Hermes root and in each `profiles/<name>/` | only `login_dir` of the Claude logins |
| `<login_dir>/.claude.json` (`~/.claude.json` for the default folder) | only `oauthAccount.emailAddress`, `organizationName`, `organizationType` |

It also lists the names of the folders in `profiles/`. It returns, per agent, only `email`,
`organisation` and `plan`.

### What it never returns or sends

Those files also hold tokens and keys. The backend parses the whole file in memory to find the fields
above, and never returns, logs or stores anything else. The plugin writes no files, has no telemetry
and makes no network requests of its own beyond the Hermes app and gateway. Its only stored data is
your two display preferences.

Anyone who can call your Hermes backend API can read the returned addresses.

## Known limits

- Only agents on this computer.
- Group chats have their own input, so chips placed under the chat input do not appear there. Keep the
  bottom bar if you work in group chats.
- Grok shows no quota: Hermes provides no reading.
- API-key providers usually have no reading; they get a chip while an agent is using them.
- Which readings belong to one account is inferred from matching reset times. Two accounts whose
  longest window resets within two minutes of each other would be merged.
- The placement under the chat input, the Settings page and the Show emails toggle are covered by tests
  with a stand-in for the app, and have not yet been tried in the running app.
- Not tested on Windows or Linux.

## Tests

    node --experimental-vm-modules --test tests/*.test.mjs
    python3 -m unittest discover -s tests

Not affiliated with or endorsed by Anthropic, OpenAI, xAI or Nous Research.

## License

MIT
