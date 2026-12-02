# Tool design: bad vs good

The bad tool is in `src/bad-tool-example.ts`. It is never registered. The good tools are in `src/server.ts`, and their storage code is in `src/notes.ts`. The rules come from the `build-mcp-server` skill's `references/tool-design.md`.

| | Bad: `notes` | Good: `list_notes`, `get_note`, `create_note`, `delete_note` |
| --- | --- | --- |
| **Name** | One vague noun. It doesn't say what the tool does. | One verb and noun per action, so each name says what it does. |
| **Description** | None, and no title. | Each says what the tool does, what it returns, when to use it and what it does NOT do. `list_notes` and `get_note` point to each other. |
| **Input schema** | `action` is any string and `data` is `unknown`, with no `.describe()`. Any input passes. | Required fields; length limits on `title` (1–100), `body` (1–2000), `limit` (1–50) and `cursor`; `id` must be a UUID; `category` is an enum with a default; every field has a `.describe()`. |
| **Output** | Always the bare text "ok", with no output schema and no id. | An `outputSchema` plus `structuredContent` and a short text summary. `create_note` returns the new id. User text is wrapped as «data», not instructions. |
| **Annotations** | None, so the host must assume the worst. Reading and deleting are mixed in one tool. | `title`, `readOnlyHint` and `destructiveHint` are set on every tool. Reads are read-only, and only `delete_note` is destructive. |
| **Errors** | Nothing can fail: a wrong action still returns "ok". | `isError` results with a next step, for example "No note with id '…'. Call list_notes to see valid ids." Bad input returns the schema's message, such as "id must be a note id (a UUID) returned by list_notes or create_note". |

## Why the good version gets called correctly more often

- **The description is the contract.** The model reads only the name, description and schema before it picks a tool. With no description, it has to guess what `notes` does and when to call it.
- **Tight schemas prevent bad calls.** A UUID `id`, length limits and a `category` enum tell the model exactly what to send. With a free-text `action` and an untyped `data`, every made-up input is accepted.
- **One tool per action, with reads and writes separate.** The skill requires reads and writes to be in separate tools, and mixing them in one tool fails the Anthropic Directory review. Separate tools also let `list_notes` and `get_note` point the model to the right sibling.
- **Annotations drive safe confirmations.** Because `readOnlyHint` and `destructiveHint` are set, a host can auto-approve reads and ask the user before `delete_note`. With no hints, the host can't tell a read from a delete.
- **Results and errors give the model its next step.** `create_note` returns the id the model needs for follow-up calls, and every error says what to do next. A bare "ok" gives the model nothing to reference and nothing to fix.
