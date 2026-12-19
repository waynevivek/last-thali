---
name: LastThali
description: Voice-first surplus wedding food handoff from caterer to night shelter to volunteer.
colors:
  paper: "#faf7f2"
  surface: "#ffffff"
  ink: "#1c1917"
  ink-muted: "#57534e"
  border: "#e7e0d5"
  accent: "#c2410c"
  accent-hover: "#9a3412"
  accent-soft: "#ffedd5"
  accent-line: "#fdba74"
  safe: "#15803d"
  safe-soft: "#dcfce7"
  safe-line: "#86efac"
  danger: "#b91c1c"
  danger-soft: "#fee2e2"
typography:
  display:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "1.75rem"
    fontWeight: 800
    lineHeight: 1.05
    letterSpacing: "-0.03em"
  headline:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "1.375rem"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "1.0625rem"
    fontWeight: 700
    lineHeight: 1.3
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "0.8125rem"
    fontWeight: 700
    lineHeight: 1.3
  numeral:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "1.875rem"
    fontWeight: 800
    lineHeight: 1
    fontFeature: "tnum"
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "2rem"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "0.18em"
    fontFeature: "tnum"
rounded:
  sm: "8px"
  md: "10px"
  control: "12px"
  card: "14px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  section: "28px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "#ffffff"
    rounded: "{rounded.control}"
    padding: "0 18px"
    height: "48px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "44px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "44px"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "16px"
---

# Design System: LastThali

## Overview

**Creative North Star: "The Handoff Ledger"**

LastThali is one meal record that changes hands three times in a single evening: a caterer records surplus, a shelter reserves it, and a volunteer carries it across the city with a 4-digit code. The interface should feel like a warm paper ledger passed between three people — flat cream sheets, hairline rules, a clear handwritten-feeling hierarchy of numbers and plain words, and one persimmon mark on the next thing to do.

The direction is the Taste Skill `afterimage` idea adapted to a task tool: two people look at the same record from opposite ends, and one detail (the meal count, the cutoff, the 4-digit code) travels between their views at the same scale. The role switcher is the seam. Everything else is ledger paper: no stock wedding or shelter photography, no gradient panels, no glass, no dashboard grid of equal stat cards. Warmth comes from the paper tone, generous type scale, and plain Hinglish-friendly copy.

**Key Characteristics:**
- Warm cream paper (#faf7f2) with white ledger sheets and ink (#1c1917) text; flat, no decorative shadow or gradient.
- One persimmon accent (#c2410c) reserved for the primary action, cutoff urgency, and the number being carried.
- Big tabular numerals for meals and timers, monospace only for codes, IDs, and clock readouts.
- Human safety stays visible: checklist, sealed/veg facts, low-confidence flags, and conflict cards are never hidden in menus.
- Mobile-first single column; desktop adds a quiet left rail for profile, refresh, and impact while the ledger stays in one readable column.

## Colors

A warm paper-and-ink palette with a single persimmon action color and two strictly semantic signal colors.

### Primary
- **Persimmon (#c2410c):** primary button fill, cutoff pills, timer and progress emphasis, the carried meal/code number, and focus rings.
- **Persimmon Deep (#9a3412):** hover/pressed state for primary actions and links.
- **Persimmon Soft (#ffedd5):** low-confidence field fill, sample-draft banner, delivery-code surface, and selected-meta tint.
- **Persimmon Line (#fdba74):** dashed/hairline borders around code surfaces, sample banners, and low-confidence fields.

### Neutral
- **Warm Paper (#faf7f2):** page background and quiet inputs/secondary buttons.
- **Ledger White (#ffffff):** cards and editable fields.
- **Ink (#1c1917):** primary text and active role tab fill.
- **Muted Ink (#57534e):** supporting copy, timestamps, and secondary labels. Used on paper or white only, never gray on colored surfaces.
- **Hairline (#e7e0d5):** 1px card borders, dividers, dashed ticket perforations, and quiet control outlines.

### Semantic
- **Safe Green (#15803d) / Safe Soft (#dcfce7) / Safe Line (#86efac):** confirmed delivery, safety checklist, sealed/veg facts, and success notices only.
- **Danger Red (#b91c1c) / Danger Soft (#fee2e2):** claim-race conflicts (409), invalid code errors, and recording live indicator only.

### Named Rules
**The One Persimmon Rule.** Persimmon is for the next action and the live number being handed off, never decoration. If two things on a screen are persimmon, one of them is the primary action and the other is the number or cutoff the user is acting on.

**The No Second Accent Rule.** No blue, purple, amber, or teal tokens. Low-confidence and sample-draft states reuse Persimmon Soft so caution reads as "look here", not as a new brand color. Green and red appear only for confirmed-safe and conflict states.

## Typography

**Display / Body / Label Fonts:** System sans stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`). It keeps the demo instant on any phone and matches the brief. **Code / Timer Font:** `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`, used only for 4-digit codes, short pickup IDs, timers, and clock times.

### Hierarchy
- **Display** (800, 28px, 1.05, -0.03em): the wordmark "LastThali" and the single big number on a ticket or receipt (meals/code/impact).
- **Headline** (700, 22px, 1.15, -0.02em): screen/section H2s ("Post surplus meals", "Open surplus feed", "Your active pickup").
- **Title** (700, 17px, 1.3): listing food names and card H3s.
- **Body** (400, 16px, 1.5): descriptions, transcript text, brief text, and helper copy. Body text never drops below 15px.
- **Label** (700, 13px, 1.3): field labels, stat captions, and pill text. Sentence case; no uppercase tracking chrome.
- **Supporting** (400, 14px, 1.45): timestamps, distances, and secondary context in Muted Ink.
- **Numeral / Code** (800 tabular 30px / mono 700 32px, letter-spacing 0.18em for codes): meals-left counts, live timer, 4-digit delivery code, and delivery receipt code.

### Named Rules
**The Carried Number Rule.** The same meal quantity or delivery code keeps the same big-numeral treatment wherever it travels (listing → reservation → ticket → receipt), so people can visually match the record across roles.

**The Mono-is-for-Codes Rule.** Monospace is never used as a costume for labels or headings; it appears only on digits the user must read back or compare (codes, timers, IDs, timestamps).

## Layout

- **Mobile (default, 320–859px):** a single centered column, max-width 600px, 16px side padding plus safe-area insets (`env(safe-area-inset-top)` / bottom). Reading order: masthead → role switcher → "Viewing as" bar → impact strip → active role screen.
- **Desktop (≥860px):** shell grows to 1040px; masthead and role switcher span the top; below them a two-column workspace with a 260px left rail (viewer bar + impact strip) and a 620px ledger column on the right. The rail never becomes a dashboard of charts.
- **Role switcher:** 3 equal segmented buttons, 56px tall, each with a role name and a 1–2 word task hint (Post surplus / Reserve meals / Deliver pickup). Active tab is Ink fill with white text and `aria-current="page"`.
- **Cards:** 14px radius, 1px hairline, 16px padding, 14px vertical stack gap; nested surfaces (ticket code panel, brief, reservation rows) use 12px radius and Warm Paper fill instead of a second white card.
- **Breakpoints:** 440px (single-column rows for forms/claims/reservation lines), 860px (rail + ledger split). Touch targets are at least 44px; primary actions are 48px.
- **Spacing rhythm:** 4/8/12/16/24/28px. More space above a section heading than below it; related label+input pairs stay tight (4–6px).

## Elevation & Depth

Flat paper layers only. Depth comes from tonal change (Warm Paper page → White ledger sheet → Persimmon Soft code surface) and 1px hairlines, not shadows. There are no drop shadows, glows, glass blurs, or gradients.

**Shadow Vocabulary:** none. If a future state needs separation, add a tonal fill or a 1px border before adding a shadow.

## Shapes

- **Cards / sheets:** 14px radius, 1px Hairline border on White over Warm Paper.
- **Controls:** inputs and secondary buttons 10–12px radius; primary buttons 12px radius; min-height 44px (48px for primary hero actions).
- **Pills:** fully rounded (999px) only for short status/meta tokens (Sealed, Veg, distance, status, "Demo data"). Pills never wrap to multi-line; long text uses plain supporting copy instead.
- **Handoff ticket:** the active pickup card uses a dashed 1px perforation rule across the card (not a side stripe) to read as a paper claim ticket; the same dashed hairline marks the 4-digit code surface and delivery receipt code.
- **Focus and selection:** 2px Persimmon outline with 2px offset on every interactive element (`:focus-visible`), and `::selection` uses Persimmon Soft.

## Components

**Role switcher.** Three-column grid of 56px segmented buttons on Paper; active is Ink fill with white text; inactive is White with Hairline. Contains name (14px 700) and task hint (11.5px 400 muted). Focus ring shared.

**Viewer bar.** A compact "Viewing as" select (44px, 16px text to prevent iOS zoom) listing demo profiles for the current role, plus a 44px "Refresh demo" secondary button. No storage/internal jargon in visible copy.

**Mode chip.** Pill on the masthead: "Demo data" in Persimmon Soft with a small persimmon dot when mock; "Live API" in Safe Soft with a green dot when live.

**Impact strip.** White ledger card with "Live impact" heading and 2×2 stat grid (Meals rescued, Shelters served, Pickups completed, Reroutes). Values are 26px tabular numerals; "Meals rescued" is Persimmon, others Ink. No gradient. Loading shows em dashes; error shows a compact Danger text line.

**Primary button.** Persimmon fill, white 16px 700 label, 48px height, 12px radius; hover deepens to Persimmon Deep; disabled drops to 50% opacity. Used once per surface for the next action.

**Secondary / quiet button.** Warm Paper fill, Ink text, Hairline border, 44px min-height, 14px 600–700 label. Hover warms the border; pressed uses Persimmon Soft. Used for Refresh, Type manually, Use sample note, Drop pickup, and race-card next action.

**Inputs.** White fill, Hairline 1px border, 10px radius, 44px height, 16px text; label 13px 700 above with 5px gap. Focus-visible shows persimmon outline. Low-confidence fields switch to Persimmon Soft fill with dashed Persimmon Line border and a "Low confidence" pill in the label.

**Caterer voice hero.** The top of the Caterer card is a recorder-first panel: a large primary "Record 15s voice note" button with a mic mark, a mic-permission/record-live state showing the countdown timer in monospace tabular digits and a pulsing dot (disabled under reduced motion), and a secondary "Speech recognition language" select + "Speak live" row beneath. After recording, the same panel shows the three-step progress (Uploading → Transcribing → Drafting) with `elapsed / 35s`, then transcript, sample fallback banner, and "Use sample note" / "Type manually instead" fallbacks when available. Manual fields stay behind the "Type manually" tab (and a collapsed "Or enter details manually" disclosure when no draft exists); once a draft arrives the editable AI draft fields appear with low-confidence pills. Safety checklist and the single "Confirm & post listing" button stay visible below; the button is disabled until the checklist is complete and a draft/manual path exists. Success turns into a confirmation card with posted meals and a "View in Shelter feed" handoff.

**Listing card (Shelter feed).** White sheet with a top row: food title + caterer name on the left, meals remaining in 30px tabular Persimmon numerals on the right ("meals left"). A meta row stacks the relative cutoff (`In 1h 20m · 6:26 PM`) in persimmon over distance and Sealed/Veg pills; then the address and gate note in plain text. Bottom claim row: 44px quantity input ("Meals to reserve") + 48px "Reserve meals" primary button, stacking to one column under 440px. 409 INSUFFICIENT_STOCK renders a full-width Danger conflict card inside the card with the big remaining vs requested numbers and the error code; LISTING_EXPIRED/NOT_FOUND get the same card anatomy with plain copy.

**Reservation row (Shelter).** Warm Paper nested row with the reserved meals count (big), status pill (ShelterClaimed / EnRoute / Delivered etc.), and the 4-digit delivery code in a dashed Persimmon Soft block with mono digits (space between characters, 20px+). Timeline sits under it.

**Claimable pickup card (Volunteer).** White sheet with quantity + shelter name, pickup ID, "Waiting for volunteer" or "Reopened" pill, reserved time, and a full-width 48px "Claim pickup" button. The list header holds the ETA input and Refresh button so the ETA is set before claiming.

**Race conflict card.** Full-width Danger card, independent of the claimable list (survives list refresh): small code pill (`ALREADY_CLAIMED`), headline "Too late: {winner name}, ETA {time}" using the real 409 details, one-sentence explanation with the current status, and one next-action button ("Claim another pickup" when others remain, otherwise "Refresh pickups").

**Handoff ticket (Volunteer active pickup).** White sheet with a dashed perforation rule, "Your active pickup" heading, status pill, and a three-part ledger row: big quantity + "meals", shelter name, ETA time. Hinglish brief block (Warm Paper fill, 12px radius) with cached/live pill, audio player when a URL exists, fallback sentence "Audio unavailable — use the text brief" when it doesn't, and readable `.brief-text` preserving line breaks. Action zone: "Start trip" (Assigned) or "Picked up" (EnRoute) as the primary; at PickedUp a dashed code panel with a large centered 4-digit input (32px mono, 0.28em tracking, numeric keypad, one-time-code autocomplete) and "Confirm delivered" primary disabled until 4 digits. "Drop pickup" secondary sits below the ticket body for Assigned/EnRoute only. Timeline follows.

**Delivery receipt (Volunteer).** After Delivered, a white sheet with a "Delivered" green stamp pill and definition list: Meals, Shelter, Pickup window (ETA → delivered time, from real pickup timestamps), Delivery code used (`code · verified`), and an impact line ("Impact +1 · N pickups completed · N meals rescued") that renders only after `GET /impact` resolves; if impact cannot load, the line is omitted rather than faked.

**Alerts and states.** Success notices use Safe Soft with safe green text; errors/conflicts use Danger Soft with danger red; informational notices use Persimmon Soft with ink/persimmon text (never blue). Empty states are dashed Warm Paper blocks with one plain next-step sentence. Loading states are short text lines ("Loading open listings…"). Every loading/empty/error state is visible in the same place the content will appear.

**Timeline.** A vertical ledger list of pickup events: small dot marker, event-type pill, timestamp in mono muted, message, actor. No left side-stripe bar. Used under reservations and active tickets.

## Do's and Don'ts

### Do:
- **Do** keep the page background `#faf7f2`, cards `#ffffff`, ink `#1c1917`, hairlines `#e7e0d5`, and the single accent `#c2410c`.
- **Do** use tabular numerals (30px/800) for meal counts and (32px mono/700) for delivery codes and timers.
- **Do** keep each screen to one primary persimmon action, 48px tall, with 44px minimum for secondary controls.
- **Do** show the human safety checklist and sealed/veg facts before posting, and keep posting disabled until the checklist is complete.
- **Do** render conflict cards full-width and persistent, using the real API `remaining`/`requested` or `winner`/`eta`/`status` fields.
- **Do** make the claim race obvious: "First to claim wins", a winner+ETA race card, and a refreshed "Waiting for volunteer" list state.
- **Do** include `:focus-visible` persimmon rings, `prefers-reduced-motion` overrides, safe-area padding, and 16px input text.
- **Do** keep copy plain and warm, in sentence case, naming the action ("Reserve meals", "Confirm delivered", "Drop pickup").

### Don't:
- **Don't** add blue/purple/amber brand colors, gradients, glassmorphism, glows, or hard offset shadows. The old blue `.alert-info` and amber sample/low-confidence colors are retired into Persimmon Soft.
- **Don't** use stock wedding, food, or shelter photography; warmth comes from paper tone and type.
- **Don't** build generic SaaS dashboard chrome: no equal card grids for stats, no sidebar of icons, no hero-metric template, no uppercase tracked eyebrow labels.
- **Don't** put a colored side-stripe bar on cards or timeline items.
- **Don't** use monospace for buttons, labels, or headings, and don't use emoji or icon fonts as icons.
- **Don't** expose internal implementation copy ("Active tab profile", "Stored in sessionStorage per tab", "Restored from GET /pickups") in the demo surface.
- **Don't** hide manual fields in front of a first-time voice user: keep the recorder as the hero and manual entry one tap away under "Type manually" or a collapsed details disclosure.
- **Don't** fake impact: only show "Impact +1" in a delivery receipt when the impact fetch succeeds, and never display a delivery code the API didn't return.
