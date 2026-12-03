package fr.nmt.atelier;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Relève périodique des imprimantes.
 *
 * On ne maintient aucun service en avant-plan : un réveil toutes les quinze
 * minutes suffit à recaler l'heure de fin, et c'est l'alarme précise déjà
 * en place (Timers.setAlarmClock) qui déclenche la notification à la seconde.
 * Résultat : pas de notification permanente, pas de batterie grignotée.
 */
public class Sync {

    private static final long PERIOD = 15 * 60 * 1000L;
    private static final String ACTION = "fr.nmt.atelier.SYNC";

    /* ---------- planification du réveil périodique ---------- */

    private static PendingIntent tick(Context c) {
        Intent i = new Intent(c, SyncReceiver.class).setAction(ACTION);
        return PendingIntent.getBroadcast(c, 4242, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void schedule(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long at = System.currentTimeMillis() + PERIOD;
        if (Build.VERSION.SDK_INT >= 23) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, tick(c));
        } else {
            am.set(AlarmManager.RTC_WAKEUP, at, tick(c));
        }
    }

    static void cancel(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(tick(c));
    }

    static boolean hasPrinters(Context c) {
        return Printers.config(c).length() > 0;
    }

    /* ---------- une relève ---------- */

    /**
     * Interroge toutes les machines configurées, en parallèle, sous contrainte
     * de temps. Met à jour l'état stocké, recale les alarmes de fin et notifie
     * les impressions qui viennent de se terminer.
     */
    static void runOnce(final Context c, int budgetSec) {
        final JSONArray conf = Printers.config(c);
        if (conf.length() == 0) return;

        final JSONObject before = Printers.states(c);
        List<Runnable> jobs = new ArrayList<>();
        final JSONObject[] results = new JSONObject[conf.length()];

        for (int i = 0; i < conf.length(); i++) {
            final int idx = i;
            jobs.add(new Runnable() {
                public void run() {
                    JSONObject one = conf.optJSONObject(idx);
                    if (one == null) return;
                    results[idx] = Printers.poll(one);
                }
            });
        }

        /* une machine par fil : hors de l'atelier, chacune attend son délai
           de connexion, et à quatre fils pour six machines les deux dernières
           n'avaient pas le temps de passer avant la fin du budget */
        ExecutorService pool = Executors.newFixedThreadPool(Math.max(1, jobs.size()));
        for (Runnable r : jobs) pool.execute(r);
        pool.shutdown();
        try {
            pool.awaitTermination(budgetSec, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
        }
        pool.shutdownNow();

        /* machines muettes sur le réseau local : le relais de l'atelier a
           peut-être un relevé plus frais, publié depuis là-bas */
        JSONObject relais = null;
        if (Relay.actif(c)) {
            boolean besoin = false;
            for (int i = 0; i < conf.length(); i++) {
                JSONObject st = results[i];
                if (st == null || !st.optBoolean("ok", false)) besoin = true;
            }
            if (besoin) {
                try {
                    relais = Relay.dernier(c);
                } catch (Throwable ignored) {
                }
            }
        }

        for (int i = 0; i < conf.length(); i++) {
            JSONObject one = conf.optJSONObject(i);
            JSONObject st = results[i];
            if (one == null) continue;
            /* pas de réponse dans le temps imparti : c'est une machine muette
               comme une autre, le relais a peut-être son relevé. Avant, elle
               était sautée, et hors du wifi de l'atelier elle disparaissait. */
            if (st == null) {
                st = new JSONObject();
                try {
                    st.put("ok", false);
                    st.put("error", "pas de réponse à temps");
                } catch (Exception ignored) {
                }
            }
            String id = one.optString("machineId", "m" + i);
            String name = one.optString("name", "Machine");

            if (relais != null && !st.optBoolean("ok", false)) {
                JSONObject r = relais.optJSONObject(one.optString("host", ""));
                if (r != null && r.optBoolean("ok", false)
                        && Relay.plusRecent(r, before.optJSONObject(id))) {
                    try {
                        r.put("relais", true);
                    } catch (Exception ignored) {
                    }
                    st = r;
                }
            }
            Printers.record(c, id, st);
            if (st.optBoolean("ok", false)) {
                react(c, id, name, before.optJSONObject(id), st);
            }
        }
    }

    /**
     * Une lecture fraîche d'une seule machine, ou null si personne ne répond.
     *
     * Sert juste avant de pousser « impression terminée » : l'alarme a été
     * posée sur une estimation, et une estimation se trompe. Mieux vaut
     * demander à la machine où elle en est que sonner sur un calcul.
     *
     * On essaie d'abord le réseau local, qui dit la vérité à la seconde.
     * Hors de l'atelier il ne répond pas, et c'est le relevé publié par le
     * Pi qui sert — à condition qu'il soit récent : un relevé d'un quart
     * d'heure annoncerait « ça imprime encore » bien après la fin.
     */
    static JSONObject relire(Context c, String machineId) {
        if (machineId == null || machineId.length() == 0) return null;
        JSONArray conf = Printers.config(c);
        JSONObject une = null;
        for (int i = 0; i < conf.length(); i++) {
            JSONObject o = conf.optJSONObject(i);
            if (o != null && machineId.equals(o.optString("machineId", ""))) {
                une = o;
                break;
            }
        }
        if (une == null) return null;

        JSONObject st = null;
        try {
            st = Printers.poll(une);
        } catch (Throwable ignored) {
        }

        if (st == null || !st.optBoolean("ok", false)) {
            try {
                JSONObject relais = Relay.actif(c) ? Relay.dernier(c) : null;
                JSONObject r = relais == null ? null
                        : relais.optJSONObject(une.optString("host", ""));
                long quand = r == null ? 0 : r.optLong("at", 0);
                if (r != null && r.optBoolean("ok", false)
                        && System.currentTimeMillis() - quand < FRAICHEUR_RELAIS) {
                    st = r;
                }
            } catch (Throwable ignored) {
            }
        }

        if (st == null || !st.optBoolean("ok", false)) return null;
        Printers.record(c, machineId, st);
        return st;
    }

    /** Au-delà, un relevé du Pi ne prouve plus rien sur l'instant. */
    private static final long FRAICHEUR_RELAIS = 20 * 60 * 1000L;

    /** Compare l'état d'avant et celui d'après, et agit en conséquence. */
    private static void react(Context c, String id, String name,
                              JSONObject prev, JSONObject now) {
        String was = prev == null ? "" : prev.optString("state", "");
        String is = now.optString("state", "");
        String file = now.optString("file", "");
        String alarmId = "p-" + id;

        /* Une erreur signalée par la machine prévient tout de suite, sans
           attendre la fin théorique du job : c'est tout l'intérêt. On ne
           notifie qu'au changement, sinon la même panne sonnerait tous les
           quarts d'heure jusqu'à ce qu'on s'en occupe. */
        String erreur = now.optString("erreur", "");
        String avant = prev == null ? "" : prev.optString("erreur", "");
        /* La même panne arrive sous deux habits : lue sur place, l'app n'a
           que le code ; relayée par le Pi, elle a son texte en clair. On
           compare le code, sinon chaque alternance resonnerait. */
        if (erreur.length() > 0 && !Fins.memeErreur(erreur, avant)) {
            Notifier.show(c, "e-" + id, name + " — " + erreur,
                    file.length() > 0 ? file : "Touche pour voir la machine.");
        }

        /* Une pause n'est pas une fin. Avant, « paused » tombait dans la
           branche d'en dessous et sonnait « impression terminée » à chaque
           filament épuisé, pendant que la machine attendait. */
        if ("printing".equals(is) || "paused".equals(is)) {
            long remaining = now.optLong("remaining", -1);
            if (remaining >= 0) {
                /* Depuis l'heure où la machine a été lue, pas depuis
                   maintenant : un relevé du Pi a jusqu'à un quart d'heure,
                   et la fin glissait d'autant. */
                long endAt = Fins.finPrevue(now.optLong("at", 0), remaining,
                        System.currentTimeMillis());
                long known = prev == null ? 0 : prev.optLong("endAt", 0);
                /* on ne replanifie que si l'estimation a bougé d'au moins
                   deux minutes : inutile de harceler AlarmManager */
                if (Math.abs(endAt - known) > 120000L) {
                    /* le dernier argument : avant de sonner, l'alarme
                       redemandera à cette machine où elle en est */
                    Timers.schedule(c, alarmId, name + " — impression terminée",
                            file.length() > 0 ? file : "La machine a fini.", endAt, id);
                }
                try {
                    now.put("endAt", Math.abs(endAt - known) > 120000L ? endAt : known);
                } catch (Exception ignored) {
                }
                Printers.putState(c, id, now);
            }
            return;
        }

        /* la machine n'imprime plus : si elle imprimait au tour précédent,
           c'est maintenant qu'il faut prévenir */
        if ("printing".equals(was) || "paused".equals(was)) {
            Timers.cancel(c, alarmId);
            if ("failed".equals(is)) {
                Notifier.show(c, alarmId, name + " — impression interrompue",
                        file.length() > 0 ? file : "La machine signale une erreur.");
            } else {
                Notifier.show(c, alarmId, name + " — impression terminée",
                        file.length() > 0 ? file : "La machine a fini.");
            }
        }
    }
}
