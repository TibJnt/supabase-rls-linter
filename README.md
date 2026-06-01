# supabase-rls-linter

A tiny CLI that catches risky Supabase RLS policies before they reach production.

Supabase security depends heavily on Row Level Security. A small mistake like forgetting `auth.uid()` or using `using (true)` can expose private user data. This tool gives developers a quick sanity check before deploying migrations.

## Usage

```bash
npx supabase-rls-linter
```

Or scan a specific directory:

```bash
npx supabase-rls-linter ./supabase/migrations
```

## What It Checks

- Tables created in SQL without `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`
- Tables with no policies
- Policies with `USING (true)` or `WITH CHECK (true)`
- Policy expressions that do not call `auth.uid()`
- `INSERT`, `UPDATE`, or `ALL` policies missing `WITH CHECK`
- Public or anonymous policies on sensitive table names:
  - `users`
  - `profiles`
  - `orders`
  - `payments`
  - `messages`
  - `private_notes`
  - `subscriptions`

## Example Output

```txt
Supabase RLS Linter

Found 3 tables.

✅ profiles: RLS enabled, 3 policies found
⚠️ messages: RLS enabled, 1 policy found
   - SELECT policy "public_read" has USING (true)
❌ users: RLS not enabled, 0 policies found
   - RLS is not enabled
   - no policies found

3 warnings found.
```

## Exit Codes

- `0`: no risky RLS patterns found
- `1`: warnings found
- `2`: invalid CLI usage or file read error

## Notes

This is an MVP linter. It parses common migration SQL shapes and intentionally uses conservative heuristics instead of executing SQL or connecting to Supabase.
