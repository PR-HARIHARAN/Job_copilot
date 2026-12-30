-- Run only in a blank disposable PostgreSQL database, without production credentials.
create role anon;
create role authenticated;
create role service_role;
create table schema_migrations(version text primary key, filename text);
create table job_matches(id uuid primary key,user_id uuid,url text,status text,applied_at timestamptz);
create table resumes(id uuid primary key,user_id uuid,job_match_id uuid,is_active boolean,
  created_at timestamptz default now(),updated_at timestamptz,review_status text);
create table application_packets(id uuid primary key default gen_random_uuid(),user_id uuid,
  job_match_id uuid,resume_id uuid,answers_snapshot jsonb,approved_at timestamptz,
  updated_at timestamptz,created_at timestamptz default now(),status text default 'draft');
create table application_answers(id uuid,user_id uuid,job_match_id uuid references job_matches(id),
  question text,draft_answer text,final_answer text);
create table application_events(user_id uuid,job_match_id uuid,packet_id uuid,status text,actor text,
  source text,receipt_url text,note text);

\ir ../../supabase/migration_v15_packet_review.sql
do $$
declare
  u uuid := gen_random_uuid();
  j uuid := gen_random_uuid();
  r uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  p uuid := gen_random_uuid();
  result jsonb;
begin
  insert into job_matches values(j,u,'https://example.org','interview');
  insert into resumes(id,user_id,job_match_id,updated_at,review_status) values(r,u,j,now(),'rejected');
  insert into application_answers values(a,u,j,'Why?','v1','');
  insert into application_packets(id,user_id,job_match_id,resume_id,answers_snapshot,resume_updated_at,posting_url)
    values(p,u,j,r,jsonb_build_array(jsonb_build_object('id',a,'question','Why?','answer','v1')),
           now(),'https://example.org');
  assert review_application_packet(gen_random_uuid(),p,'ready') ? 'error';
  assert review_application_packet(u,p,'submitted') ? 'error';
  assert review_application_packet(u,p,'ready') ? 'error';
  update resumes set review_status='approved';
  update application_answers set final_answer='v2';
  assert review_application_packet(u,p,'ready') ? 'error';
  assert (select status='draft' from application_packets where id=p);
  update application_answers set final_answer='v1';
  result := review_application_packet(u,p,'ready');
  assert result->'packet'->>'status'='ready';
  assert (select status='interview' from job_matches where id=j);
  assert review_application_packet(u,p,'ready') ? 'error';
  assert review_application_packet(u,p,'submitted')->>'job_status'='interview';
  assert review_application_packet(u,p,'submitted') ? 'error';
  assert (select count(*)=1 from application_events);
  update job_matches set status='saved', applied_at=null;
  update application_packets set status='draft',approved_at=null;
  update resumes set updated_at=now()+interval '1 second';
  assert review_application_packet(u,p,'ready') ? 'error';
  update resumes set updated_at=now();
  insert into application_packets(user_id,job_match_id,created_at) values(u,j,now()+interval '1 day');
  assert review_application_packet(u,p,'ready') ? 'error';
  delete from application_packets where id<>p;
  assert review_application_packet(u,p,'ready')->>'job_status'='ready_to_apply';
  assert review_application_packet(u,p,'not_submitted')->>'job_status'='ready_to_apply';
  assert review_application_packet(u,p,'submitted')->>'job_status'='applied';
end $$;
