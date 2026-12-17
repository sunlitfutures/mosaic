-- What each of Arbitration's turns used (docs/arbitration.md, "The agent's log"): tokens in four parts (new input,
-- cache writes, cache reads, output) and that turn's cost in dollars, as its box reports them on the turn's "done"
-- entry. Older entries have none; their cost is only the running total in cost_usd.
ALTER TABLE arb.log ADD COLUMN IF NOT EXISTS usage jsonb CHECK (usage IS NULL OR jsonb_typeof(usage) = 'object');
