-- ============================================================
--  Tournoi de Noël : verrou serveur (à exécuter UNE FOIS dans Supabase > SQL Editor).
--  Avant le 25/12 à 00:00 (heure de Paris), la base ne livre la partie du tournoi de Noël
--  qu'aux admins (stof) : ni les joueurs de la page noel/, ni les membres du club ne peuvent
--  lire les tirages avant l'heure, même en interrogeant la base directement.
--  Le tournoi lui-même se crée depuis la page noel/?essai (bouton réservé à stof).
-- ============================================================
drop policy if exists "auth read" on prepared_games;
create policy "auth read" on prepared_games
  for select using (
    is_admin() or (
      (is_club() or (auth.uid() is not null and est_tournoi_public(tournament_id)))
      and not exists (select 1 from tournaments t
                       where t.id = prepared_games.tournament_id
                         and t.name ~* 'no(e|ë)\u0308?l' and now() < timestamptz '2026-12-24 23:00:00+00')
    )
  );

