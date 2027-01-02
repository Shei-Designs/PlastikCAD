# Roadmap

What is left to do on PlastikCAD, in one place: what can be built now, what
needs a session together first, what is waiting on a check or a decision,
and what was deferred or dropped on purpose. It is kept here, in the
repository, until version 1.0.0; from then on the work is tracked as public
issues.

What is built is described in the README, and how it came about is in the
git history.

## Left to choose from

By touch:

- **What the app says by touch**, put by for now, to be talked through as
  one question:
  icon buttons have no name a finger can see (they are in tooltips; a long
  press is not to be used for it), hints speak of clicks and Esc, and the
  list of shortcuts is long and always in the side panel.
- **The inspector by touch**: a part with many settings has to be scrolled;
  whether its layout can ask for less of that is to be seen on the device.
- Small targets outside what the tests measure (the view buttons, the
  buttons of an Objects row, the panel tabs); the help marks, to be tried
  on the device.

Small things known and left:

- On Android an export replaces an earlier file of the same name without a
  word.
- The ten minutes between two earlier saves of a project start over with the
  app.
- A guide for a first start: there is none, and none has been decided on.

## Not decided

Things people would look for and not find:

- Hollowing a solid to a wall thickness.
- Drawing a profile in the app.
- A drawing with dimensions.
- A smooth corner where filleted edges meet at a curved face: they meet in a
  crease there.

## Phases that need a session first

Each of these changes how the app is used, so its features and approach are
agreed in a working session before anything is built.

| Phase | What | What the session has to settle |
|---|---|---|
| 7 | **Robot mode**, made dependable | Found by building a real robot with it, start to finish, on the desktop and on the tablet. The robot is a Unitree Go2: its meshes brought in and the quadruped rebuilt in the app alone, then exported to every target and tried there (ROS 2 with Gazebo, MuJoCo, Isaac Sim). Still open: the inspector's wording and touch sizes, from the hands-on build; filling a row of number boxes from one paste or one typed line; renaming the copies of a leg together; robot mode on the tablet beyond a plain rover; a rover with three wheels a side, which turns about 57 % in Isaac Sim where plain friction gives 47 % (PhysX's sliding friction leans off the way the wheels slip). Not yet tried: the mecanum presets against a vendor's own wheel. Until then the mode is experimental: crashes and wrong output are fixed, behaviour is not polished. |
| 9 | **AI features** | The assistant is in the desktop app: a request in words, a preview, Accept or Discard, with the user's own API key. First comes making it dependable: tried with each provider on real designs, long requests and large ones, until it is fit for a release. It has a tab of the right panel, with a history of the chats about each design, and sets robots up in robot mode (all of 60 trial requests done right over the five providers). Models on the user's own computer work too, through Ollama: two that fit a 12 GB card do most simple requests right. Then what is missing: the tablet, and Ollama on another computer of the user's. Last, other ways in than an API key, where a provider allows them: a ChatGPT plan through OpenAI's sign-in for open-source apps that run locally (to settle first: whether a distributed app needs approval, and what the data is used for); an extension for Claude's desktop app that drives PlastikCAD, since Anthropic does not let other apps use a Claude plan; and OpenRouter's sign-in, which hands over a key with a spending limit. |
| 10 | **Release** | The Play Console set-up and the Android signing key, the APK attached to releases, the store listing and screenshots, the color register, code signing for Windows and macOS. Signing the update files in a step of its own, after the build, so the key is not at hand while the build runs. The tablet held upright: the app is made to be held sideways, but from Android 17 an app on a large screen can no longer refuse to turn or to be resized, so upright and split-screen have to stay usable (there the open inspector covers the Dimensions box's number boxes and six toolbar buttons, a first start shows a bare plate, the "Custom" tile opens a hidden inspector, and the hint bar is cut by the Library); it is not what the app is made for and need not be as good, but it is not to be neglected. |

## Waiting on a check

Things only the real devices and accounts can show.

- The phone's viewer on a real phone, with a real Drive account.
- Installing an update, and the Windows app.
- Memory on a real tablet, and a project of hundreds of megabytes, saved to
  the tablet's storage on every edit.
- Google Drive with a large import: the `Assets` folder appears, the design
  file on the Drive stays small, and the tablet opens and edits it.
- A Drive upload of more than 4 MB.
- A STEP file from Fusion 360: that it opens, with its names and colors.
- On the tablet: PLY, zip and STEP import, STEP export, the licenses in the
  About box.
- On the tablet held upright: that every flow can still be done.
- On the tablet: how long a STEP export of a helical gear and of a bolt
  takes (about a second each on a desktop).
- A STEP file with a helical gear and a bolt opened in Fusion 360.
- On the tablet: inches (**File → Units…**): the boxes, the entry sheet,
  the snap steps and the grid.
- On the tablet: a swipe that begins on a slider scrolls the inspector, and
  a drag along it or a tap still sets it (#66).
- On the desktop: saving a STEP export through the dialog.
- A `.gltf` with its files apart, picked on Android.
- The French glossary (`src/i18n/fr/glossary.md`).
- Figures taken from memory or a single source: the M14 countersink, the
  M14 to M20 clearance holes, the heat-set insert bores, the M2 and M2.5
  head sizes, the motor presets, the V-belt groove sizes, the inch thread,
  head and nut sizes, the inch clearance holes and countersunk heads, the
  timing belts' thickness behind their teeth (*Timing belt section*).
- Google Drive's "Clean up…" against a real Drive.
- The desktop app on a Mac: STEP and compressed glTF files, then an export.

## Deferred

Not dropped: put by, to come back to.

- Languages other than English and French.
- **Bevel gears as true surfaces in STEP files.** They go out as facets
  today, which is right for every setting but large and not to be picked
  in a CAD program. In the trial of 2026-11-11 the smooth form came out
  right for larger gears and wrong for a pinion of twelve teeth (1.2% off
  in volume; the checks would send it out as facets). To come back to:
  find why the pinion fails, then decide whether rewriting the generator
  is worth it.
- True surfaces in STEP files for a throated worm wheel and for threads of
  eight starts on a thin shaft, which also go out as facets. (Eggs, tall
  domes and oval cones cannot be done at all: a STEP file does not keep an
  oval turned round an axis.)
- Fractions of an inch typed into a box: inches are decimal.
- The browser tests in WebKit as well as Chromium: the script that tries
  the built apps before a release (`pnpm check:apps`) runs the desktop app
  itself, which is WebKit; taken up only if a fault gets past it.
- Lettering in scripts that need shaping (Arabic, Hebrew, the Indic scripts)
  or thousands of characters (Chinese, Japanese, Korean): each needs fonts of
  megabytes fetched when asked for, and the first three a shaping engine.
- Numbers written the way the language writes them, W / D / H translated,
  the test-drive keys by position on other keyboards, the native side's
  error messages in the app's language.
- French text that is cut (long names on the part tiles): the English
  layout comes first.
- Splitting large imports out of the project files on the device, as is done
  on the Drive: a project stays one whole file that can be copied out by
  hand, until a real large project shows the saving is worth that.

## Dropped

Decided against; not to be proposed again.

- A gesture to select what is behind an object: Ghost is how it is reached.
- Snapping while moving, and a work plane.
- A preview of meshed gears turning together: it shows something and does
  nothing. The wizard already places a mate where it meshes, and a mate is a
  part of its own afterwards, with nothing to say it still meshes.
- Example projects in the app: tutorials are published instead.
- An enclosure made from a board: a box is built by hand, as any other.
- Volume and weight of the selection outside robot mode: materials and
  mass belong to robot mode, where the formats ask for them.
- A list of the standard parts in a design.
- A link to pass a design on, or anything else that needs a server kept
  running: a feature works on the device or through the user's own Google
  Drive.
- A way to keep the Dimensions box off the handles: the view is moved.
- A section view (the model cut by a plane to look inside).
- STEP for meshes as tessellated shapes. Tried on 2026-11-11: the file is 35
  times smaller, but FreeCAD draws nothing for such a body and fails when
  it is cut, the slicers cannot read it, and nothing says Fusion takes it.
- Steppers on the number boxes.
- A change to Android's backup: it stays at the system's default, which
  brings the projects back after a restore.
- In robot mode: a two-click joint tool, dragging to re-parent, axis
  defaults for round children, shaft-aware parts, an automatic base.
