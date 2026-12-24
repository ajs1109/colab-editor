-- What the owner would type after reading the output of scripts/preflight.sql for old-data.sql.
-- The statements follow its "advice" column. Used by scripts/upgrade-test/run.mjs.

alter table public.file_tree alter column name type text;
alter table public.file_tree alter column type type text;
alter table public.file_tree alter column extension type text;
alter table public.commits alter column committer_id drop not null, drop constraint commits_committer_id_fkey,
  add constraint commits_committer_id_fkey foreign key (committer_id) references public.users (id) on delete set null;
drop function public.handle_new_user() cascade;

update public.users set name = 'ada-2' where id = '00000000-0000-4000-8000-000000000002';
update public.projects set name = 'site-old' where id = '00000000-0000-4000-8000-0000000000a2';
delete from public.project_members where id = '00000000-0000-4000-8000-0000000000b3';
update public.project_members set role = 'write' where id = '00000000-0000-4000-8000-0000000000b4';
delete from public.file_tree where id in ('00000000-0000-4000-8000-0000000000d5', '00000000-0000-4000-8000-0000000000d2');

revoke all on public.member_directory from anon, authenticated;
revoke all on function public.find_user_by_email(text) from public, anon, authenticated;
drop policy "Anyone can upload" on storage.objects;
update public.users set name = 'root-ada' where id = '00000000-0000-4000-8000-000000000004';
update public.users set name = 'john' where id = '00000000-0000-4000-8000-000000000003';
update public.projects set name = 'my-project' where id = '00000000-0000-4000-8000-0000000000a3';
