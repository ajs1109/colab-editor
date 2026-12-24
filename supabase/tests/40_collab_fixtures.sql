-- Shared by the 4x tests: `\ir 40_collab_fixtures.sql` right after `begin;`.
-- Users, projects and history as in 10_fixtures.sql, with blobs.
\ir 10_fixtures.sql

insert into public.blobs (project_id, sha256, size, content)
select project_id, encode(sha256(convert_to(content, 'UTF8')), 'hex'), octet_length(content), content from public.file_tree;
update public.file_tree set blob_sha = encode(sha256(convert_to(content, 'UTF8')), 'hex');

create function tests.sha(content text) returns text language sql as
  $$ select encode(sha256(convert_to(content, 'UTF8')), 'hex') $$;
create function tests.b64(content text) returns text language sql as
  $$ select translate(encode(convert_to(content, 'UTF8'), 'base64'), E'\n', '') $$;
create function tests.project() returns uuid language sql as
  $$ select '00000000-0000-0000-0000-0000000000b1'::uuid $$;
create function tests.head() returns uuid language sql security definer as
  $$ select head_commit_id from public.projects where id = tests.project() $$;
-- Act as user a1 … a7 or as 'anon'
create function tests.act(who text) returns void language plpgsql as $$
begin
  if who = 'anon' then
    perform tests.login_anon();
  else
    perform tests.login_as(('00000000-0000-0000-0000-0000000000' || who)::uuid);
  end if;
end
$$;
-- "state|message|detail" of a statement that must fail
create function tests.error_of(stmt text) returns text language plpgsql as $$
declare
  v_detail text;
begin
  begin
    execute stmt;
  exception when others then
    get stacked diagnostics v_detail = pg_exception_detail;
    return concat_ws('|', sqlstate, sqlerrm, nullif(v_detail, ''));
  end;
  raise exception 'expected an error, but it succeeded: %', stmt;
end
$$;

-- Live drafts of the private project. The "updates" are plain words here.
create function tests.open(path text, seed text default null, base text default null, gen integer default null, since bigint default null)
returns jsonb language sql as
  $$ select public.collab_open(tests.project(), path, tests.b64(seed), tests.sha(base), gen, since) $$;
create function tests.push(path text, gen integer, data text) returns text language sql as
  $$ select concat_ws('/', r ->> 'seq', r ->> 'logLength') from public.collab_push(tests.project(), path, gen, tests.b64(data)) r $$;
-- "generation|snapshot|updates|seq|logLength|dirty", or null without a draft
create function tests.show(state jsonb) returns text language sql as $$
  select concat_ws('|', state ->> 'generation',
                   coalesce(convert_from(decode(state ->> 'snapshot', 'base64'), 'UTF8'), '-'),
                   (select coalesce(string_agg(convert_from(decode(u, 'base64'), 'UTF8'), ',' order by n), '-')
                      from jsonb_array_elements_text(state -> 'updates') with ordinality x (u, n)),
                   state ->> 'seq', state ->> 'logLength', state ->> 'dirty')
   where state is not null $$;
create function tests.draft(path text) returns text language sql as $$ select tests.show(tests.open(path)) $$;
