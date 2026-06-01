import assert from "node:assert/strict";
import { test } from "node:test";
import { formatResults, lintSqlFiles } from "../src/linter.js";

function lint(content) {
  return lintSqlFiles([{ path: "migration.sql", content }]);
}

test("reports a safe table with RLS and scoped policies", () => {
  const result = lint(`
    create table profiles (
      id uuid primary key,
      user_id uuid not null
    );

    alter table profiles enable row level security;

    create policy "profiles_select"
      on profiles
      for select
      to authenticated
      using (auth.uid() = user_id);

    create policy "profiles_insert"
      on profiles
      for insert
      to authenticated
      with check ((select auth.uid()) = user_id);
  `);

  assert.equal(result.tables.length, 1);
  assert.equal(result.warnings.length, 0);
  assert.match(formatResults(result), /✅ profiles: RLS enabled, 2 policies found/);
});

test("warns when a created table has no RLS and no policies", () => {
  const result = lint(`
    create table users (
      id uuid primary key
    );
  `);

  assert.deepEqual(result.warnings.map((warning) => warning.code), [
    "rls-disabled",
    "no-policies"
  ]);
});

test("warns about true, missing auth.uid, missing with check, and public access", () => {
  const result = lint(`
    create table messages (
      id uuid primary key,
      user_id uuid not null
    );

    alter table messages enable row level security;

    create policy "public_read"
      on messages
      for select
      to anon
      using (true);

    create policy "update_without_check"
      on messages
      for update
      to authenticated
      using (owner_id = user_id);
  `);

  assert.deepEqual(result.warnings.map((warning) => warning.code), [
    "policy-uses-true",
    "public-sensitive-table",
    "missing-auth-uid",
    "missing-with-check"
  ]);
});

test("matches quoted public identifiers across statements", () => {
  const result = lint(`
    create table "public"."orders" (
      id uuid primary key,
      user_id uuid not null
    );

    alter table public.orders enable row level security;

    create policy "orders_insert"
      on "orders"
      for insert
      to authenticated
      with check (auth.uid() = user_id);
  `);

  assert.equal(result.tables.length, 1);
  assert.equal(result.tables[0].display, "orders");
  assert.equal(result.warnings.length, 0);
});

test("keeps semicolons inside functions from splitting SQL statements", () => {
  const result = lint(`
    create function public.touch_updated_at()
    returns trigger
    language plpgsql
    as $$
    begin
      new.updated_at = now();
      return new;
    end;
    $$;

    create table private_notes (id uuid primary key, user_id uuid not null);
    alter table private_notes enable row level security;
    create policy "private_notes_select" on private_notes for select to authenticated using (auth.uid() = user_id);
  `);

  assert.equal(result.tables.length, 1);
  assert.equal(result.warnings.length, 0);
});
