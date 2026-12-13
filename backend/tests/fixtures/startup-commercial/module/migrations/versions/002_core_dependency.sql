-- Deliberately requires Core's real table: the former startup order fails here.
-- No private package code or vendor-specific schema is needed by this fixture.
ALTER TABLE public."case" ADD COLUMN startup_regression_marker text;
CREATE TABLE startup_commercial.receipt (
    id integer PRIMARY KEY,
    note text NOT NULL,
    case_id uuid REFERENCES public."case" (id)
);
INSERT INTO startup_commercial.receipt (id, note) VALUES (1, 'first startup');
