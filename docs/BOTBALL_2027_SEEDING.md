# 2027 Botball draft seeding template

Source: `2027_Botball_Seeding_Score_Sheet_DRAFT.xlsx` (`Score Sheet`,
`Example Run`, and `Notes`).

Add the JSON array in `templates/botball-2027-seeding-scoring-fields.json` as a
**Scoring Field Template** on the **Score Sheets** page. Select it in the
scoresheet wizard with type **Seeding** (not **Double Seeding**). The wizard adds
the team and round fields; Side A and Side B are two parts of one team's score.

Each side has count inputs with point rates and an area subtotal for each
section. Each object should be counted once, in its highest scoring position at
rest. For Midway, count objects touching that side's surface and not touching
black tape. The form records counts, not individual objects, so judges apply
these rules.

## Inventory limits

Either side can score objects from the entire table. Count fields cap each entry
at 1 Botguy, 6 darts, 8 loose rings, 10 small ducks, 2 large (lucky) ducks, 6
pickleballs, or 50 poms (10 each of five colors), as applicable. The other four
rings are on Ring Pull, which records one past-the-mark result per side.
These are per-field limits; judges still ensure the same objects are not
counted across categories or sides. In particular, count no more than six
cups across all stacks on both sides combined.

## Scoring

- A matching small duck in Prize Pond is **50 points**, not the earlier 40.
- Enter one Cup Stack row per stack, with its own state (Nested: 200, Nested
  with Open End Up: 300, or Free-Standing: 600) and 2–6 cups. Each row scores
  state points × cups; incomplete rows score nothing. Rows are added as needed,
  up to three per side. Sum the row scores for the side's Cup Stack subtotal,
  which counts as only one game for that side's multiplier.
- Each side's multiplier counts games with a positive area total. Midway does
  not count as a game, but its points are multiplied. The minimum multiplier
  is **1**. Add the two multiplied side totals for the round score.

The workbook's Example Run totals are **8,796** on Side A and **975** on Side B,
for **9,771** combined.

If an earlier single-stack draft is already imported, update the field template
and generate a new seeding scoresheet for future runs. Keep the old scoresheet
for reviewing submissions made with that draft.
