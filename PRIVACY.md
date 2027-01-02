# What leaves your computer

PlastikCAD has no server, no account and no telemetry. Your designs are files
on your own device. Four things can use the network, and all but the first
only when you ask for them:

| What | When | Goes to |
| --- | --- | --- |
| Looking for a newer version | When the desktop app starts; **File → About** turns it off | GitHub |
| Google Drive | Once you link one | Google, under your own account |
| The assistant | Each time you ask it something | The AI provider you picked, under your own account |
| Pages opened in your browser | When you press the button for one | That page |

## The assistant

**What is sent.** With each request: your words, the commands the assistant may
use, and a description of the objects you selected (their names, kinds, sizes,
positions, colors, settings and lettering). With nothing selected it is about
the whole design: a small one is described in full, a large one by an outline
or by how many there are of what, and the assistant then reads the objects it
needs. As it works, what its commands answered; and, to have it check its work,
measurements and pictures of those objects (no pictures to DeepSeek V4 Pro,
which takes none).

In Robot mode the same goes for the links you selected, or all of them, with
their weights and materials, and for the joints, motors, sensors and drive of
the robot, and what the checks say of them. With a joint or a sensor selected,
the links it is on are described too.

Each request in a chat sends the chat so far again, with the descriptions and
pictures that were sent in it. **New chat** starts with nothing behind it. When
you pick another provider or model within a chat, the words of the chat go to
that one too.

With objects selected, nothing of the others is added but how many there are, and
that one of them is in the way, or is left with nothing under it, where that is
so. The assistant cannot change them either.

Imported models go as a name and a size, not as their mesh, though they show in
the pictures. The file's path, your other projects, your Google account and your
key are not part of it. **AI log** in the assistant's settings saves a report of
everything sent to every provider since the app started, word for word and with
its pictures. It is kept in memory until the app closes, and goes nowhere but the
file you save.

**What is kept.** The chats are kept on your computer, by design: what you and
the assistant said, without designs or pictures. They are not part of the
project's file and do not go to Google Drive. The last hundred are kept. In
**History** the bin beside a chat deletes it, and **Clear** in the
assistant's settings deletes all of them.

**Where it goes.** From your computer straight to the provider, over TLS. The
addresses are fixed in the app
([`src-tauri/src/ai.rs`](src-tauri/src/ai.rs)), and no redirect is followed.

**What it can do.** Only the commands in
[`src/ai/commands.ts`](src/ai/commands.ts), on the open design. It cannot read
or write files, open pages or run programs, and nothing it makes is in your
design before you press **Accept**.

**What the provider does with it** is up to its terms. This is what they said
when they were last read, on 2027-01-01, for use with an API key:

| Provider | Trains on it | Keeps it | Terms |
| --- | --- | --- | --- |
| Anthropic | No, by default | Deleted within 30 days; longer if flagged as misuse | [Training](https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training), [storage](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data) |
| OpenAI | No, by default | Up to 30 days | [Your data](https://developers.openai.com/api/docs/guides/your-data) |
| Google, paid tier (billing set up) | No | "A limited period" | [Terms](https://ai.google.dev/gemini-api/terms) |
| Google, free tier (a key without billing) | Yes, and people may read it; not in the EEA, Switzerland and the UK, where the paid terms apply | Not stated there | [Terms](https://ai.google.dev/gemini-api/terms) |
| Mistral | Depends on your plan and account settings | Not found in its commercial terms | [Terms](https://legal.mistral.ai/terms/commercial-terms-of-service) |
| DeepSeek | Its policy allows it | As long as you have an account; stored in China | [Policy](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html) |

## How API keys are kept

- A key is typed in one box, in the assistant's settings. It goes from there to
  the native part of the app, which has no command that gives it back: the
  window can only ask whether there is one.
- It is kept in the system's keychain: Keychain on macOS, Credential Manager on
  Windows, the Secret Service (GNOME Keyring, KWallet) on Linux. Where there is
  none it is held in memory until the app closes, and is never written to a
  file.
- It is never in a design, the app's preferences, Google Drive or the report
  the About box makes. A request or an answer that holds something like a key is
  not sent.
- **Remove key** in the settings deletes it. If you think a key got out, also revoke
  it at the provider.

What this cannot protect against:

- Another program running under your own account on the same computer. A keychain
  keeps keys from other users and from whoever copies the disk, but on Linux and
  Windows not from such a program.
- A Linux keyring with an empty password, as some set up to log in without one.
  GNOME Keyring then keeps what is in it unencrypted, and the app cannot tell.
- Memory. While the app runs it holds the key as it is, to send it. The native
  part wipes its copy when done with it; the box the key was typed in may leave
  one for a while. The system can write memory to the disk (swap, hibernation, a
  crash dump), where an encrypted disk protects the first two if they are on it.

A key made for this app alone, with a spending limit, keeps the harm small.

The assistant is in the desktop app only. The Android app and the browser build
hold no keys.

## Google Drive

The app asks for access to the files it made itself, and no others
(`drive.file`). The sign-in is kept in the system's keychain too. On a Linux
session without one it is kept in the app's own storage, unencrypted, so that
the link lasts; unlink the Drive if that is not what you want.
