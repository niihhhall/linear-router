# Migrations

Plain SQL files, run once each in name order by `pnpm db:migrate` (`src/services/migrator.ts`). Never edit a file after it ran; add a new one.

## Reserved numbers (Wave 2, set 2026-12-03)
The Wave 1 groundwork needs no schema, so it has no migration.

| Number | Lane | For |
|---|---|---|
| 0001 | done | `0001_init.sql` |
| 0002 | done | `0002_two_way.sql`: sync back (T11) |
| 0003 | done | `0003_phase2.sql`: project details (T12), documents (T22), cycles (T23) |
| 0004 | released | MCP (T13 to T15) needed no schema |
| 0005 | done | `0005_phase4.sql`: catch-up cursors (T16) |
| 0006 | done | `0006_project_updates.sql`: project updates copied hub to client |
| 0007 | done | `0007_notion.sql`: client dashboards in Notion |

Rules:
- One file per lane, named `000N_<short_name>.sql`. A lane that needs a second file takes the next free number (0006 and up) and writes it here.
- A lane that needs no schema says so here when it lands, and its number is released.
- The migrator refuses a file that sorts before one that already ran. Run `pnpm db:migrate` on Render only when every lower number has landed or been released. A lane that lands after a higher number already ran renames its file to the next free number.
