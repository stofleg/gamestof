-- ============================================================
--  Tournoi de Noël : résultats des autres visibles SEULEMENT une fois sa propre partie finie.
--  À exécuter UNE FOIS dans Supabase > SQL Editor (idempotent). Ne change rien pour les
--  autres tournois publics (tournoi de la Mort).
--   • resultats_partie_publique : feuilles de route, mots joués, scores (+ total_score) ;
--   • classement_public : classement du tournoi ;
--   • règle de lecture de prepared_game_results (membres du club, lecture directe).
--  Les admins (stof) voient tout.
-- ============================================================
-- Fonctions utilitaires (security definer : pas de récursion dans les règles RLS)
create or replace function public.est_partie_noel(p_game bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from prepared_games g join tournaments t on t.id = g.tournament_id
                  where g.id = p_game and t.name ~* 'no(e|ë)\u0308?l');
$$;
create or replace function public.a_fini_partie(p_game bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from prepared_game_results
                  where prepared_game_id = p_game and player_id = current_player_id()
                    and paused is null and summary is not null);
$$;
grant execute on function public.est_partie_noel(bigint) to authenticated;
grant execute on function public.a_fini_partie(bigint) to authenticated;

-- Lecture directe de la table (membres du club) : pour une partie de Noël, seulement sa propre
-- ligne tant qu'on n'a pas fini. Ailleurs, rien ne change (le club voit tout).
drop policy if exists "auth read" on prepared_game_results;
create policy "auth read" on prepared_game_results
  for select using (
    player_id = current_player_id() or is_admin()
    or (is_club() and (not est_partie_noel(prepared_game_id) or a_fini_partie(prepared_game_id))));

drop function if exists public.resultats_partie_publique(bigint);
create or replace function public.resultats_partie_publique(p_game bigint)
returns table (player_id bigint, name text, sum_neg int, total_time_seconds int,
               played_on_mobile boolean, details jsonb, summary jsonb, total_score bigint)
language sql stable security definer set search_path = public as $$
  select r.player_id, p.name, r.sum_neg, r.total_time_seconds, r.played_on_mobile, r.details, r.summary, r.total_score::bigint
    from prepared_game_results r
    join players p on p.id = r.player_id
   where r.prepared_game_id = p_game
     and est_partie_publique(p_game)
     and auth.uid() is not null
     and r.paused is null                  -- parties terminées seulement
     and (is_admin() or not est_partie_noel(p_game) or a_fini_partie(p_game));
$$;
revoke all on function public.resultats_partie_publique(bigint) from public, anon;
grant execute on function public.resultats_partie_publique(bigint) to authenticated;

drop function if exists public.classement_public(bigint);
create or replace function public.classement_public(p_tournament bigint)
returns table (rang int, joueur text, parties int, total_parties int, total_points bigint,
               total_neg bigint, temps_total bigint, retard_min int, jigsaw_pts int, score_final bigint)
language sql stable security definer set search_path = public as $$
  with partie as (select id from prepared_games where tournament_id = p_tournament),
  noel as (select exists (select 1 from tournaments t where t.id = p_tournament and t.name ~* 'no(e|ë)\u0308?l') as est_noel,
                  exists (select 1 from prepared_game_results m join partie g on g.id = m.prepared_game_id
                           where m.player_id = current_player_id() and m.paused is null and m.summary is not null) as a_fini),
  nb as (select count(*)::int as n from partie),
  res as (
    select p.name as joueur, count(*)::int as parties,
           coalesce(sum(r.total_score), 0)::bigint as total_points,
           sum(r.sum_neg)::bigint as total_neg,
           coalesce(sum(r.total_time_seconds), 0)::bigint as temps_total
      from prepared_game_results r
      join partie g on g.id = r.prepared_game_id
      join players p on p.id = r.player_id
      cross join noel
     where est_tournoi_public(p_tournament)
       and r.paused is null                       -- partie terminée (paused = état de reprise)
       and p.name <> 'admin'                      -- comme Topissimo : seul le compte « admin » est exclu
       and (is_admin() or not est_noel or a_fini)  -- Noël : classement visible une fois sa partie finie
     group by p.name
  ),
  jig as (
    select p.name as joueur, r.total_time_seconds as t,
           coalesce((r.summary->>'ab')::boolean, false) as ab
      from prepared_game_results r
      join prepared_games g on g.id = r.prepared_game_id and g.tournament_id = p_tournament and g.mode = 'puzzle'
      join players p on p.id = r.player_id
     where r.paused is null and r.summary is not null and p.name <> 'admin'
  ),
  jig_min as (select min(t) as t from jig where not ab),
  meilleur as (
    select min(res.temps_total) as t from res, nb where res.parties = nb.n and nb.n > 0
  ),
  calc as (
    select res.*, nb.n as total_parties,
           (res.parties = nb.n and nb.n > 0) as termine,
           case when res.parties = nb.n and nb.n > 0
                then (floor(greatest(0, res.temps_total - meilleur.t) / 60.0))::int end as retard_min,   -- minutes entières
           (case when jig.joueur is null then 0
                 when jig.ab then (case when jig.t < 900 then 0
                                        else round(125 + 75 * least(1.0, (jig.t - 900) / 900.0)) end)
                 else 250 + greatest(0, 250 - round(3.0 * greatest(0, jig.t - jig_min.t) / 60.0)) end)::int as jigsaw_pts
      from res cross join nb cross join meilleur cross join jig_min
      left join jig on jig.joueur = res.joueur
  )
  select case when termine
              then (rank() over (partition by termine order by (total_points + jigsaw_pts - retard_min) desc, temps_total asc))::int end as rang,
         joueur, parties, total_parties, total_points, total_neg, temps_total, retard_min, jigsaw_pts,
         case when termine then (total_points + jigsaw_pts - retard_min)::bigint end as score_final
    from calc
   order by termine desc, (total_points + jigsaw_pts - coalesce(retard_min, 0)) desc, parties desc, temps_total asc;
$$;
grant execute on function public.classement_public(bigint) to authenticated;
