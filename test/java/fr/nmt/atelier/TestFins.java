package fr.nmt.atelier;

/**
 * Vérifie la décision d'une alarme de fin d'impression.
 *
 *   javac -d /tmp/fins app/src/main/java/fr/nmt/atelier/Fins.java \
 *         test/java/fr/nmt/atelier/TestFins.java
 *   java -cp /tmp/fins fr.nmt.atelier.TestFins
 *
 * Rien d'Android ici : c'est tout l'intérêt de l'avoir isolée.
 */
public class TestFins {

    private static int passes = 0;
    private static int ratees = 0;

    private static void verifie(String titre, boolean condition, String detail) {
        if (condition) {
            passes++;
            System.out.println("  ok   " + titre);
        } else {
            ratees++;
            System.out.println("  ECHEC " + titre + " — " + detail);
        }
    }

    public static void main(String[] args) {
        long m = 60000L;

        // --- la machine imprime encore : on se taît et on repousse ---
        long d = Fins.delaiAvantDeSonner("printing", 7);
        verifie("une machine qui imprime encore repousse l'alarme de ce qu'il reste",
                d == 7 * m, String.valueOf(d));

        d = Fins.delaiAvantDeSonner("printing", 1);
        verifie("mais jamais moins de deux minutes, pour ne pas sonner en boucle",
                d == Fins.REPOS_MIN, String.valueOf(d));

        d = Fins.delaiAvantDeSonner("printing", 0);
        verifie("zero minute restante et toujours en cours : deux minutes aussi",
                d == Fins.REPOS_MIN, String.valueOf(d));

        d = Fins.delaiAvantDeSonner("printing", -1);
        verifie("un restant inconnu ne fait pas notifier a tort",
                d == Fins.REPOS_MIN, String.valueOf(d));

        d = Fins.delaiAvantDeSonner("printing", 60 * 24 * 7);
        verifie("une lecture farfelue est plafonnee a six heures",
                d == Fins.REPOS_MAX, String.valueOf(d));

        // --- une pause n'est pas une fin ---
        d = Fins.delaiAvantDeSonner("paused", 12);
        verifie("un changement de filament au milieu d'un plateau n'est pas une fin",
                d == 12 * m, String.valueOf(d));

        // --- la machine a fini : on notifie ---
        verifie("une machine qui a fini fait sonner l'alarme",
                Fins.delaiAvantDeSonner("finished", 0) == 0, "");
        verifie("une machine a l'arret aussi",
                Fins.delaiAvantDeSonner("idle", -1) == 0, "");
        verifie("et une machine en erreur, surtout",
                Fins.delaiAvantDeSonner("failed", 30) == 0, "");

        // --- personne n'a repondu : on notifie comme avant ---
        verifie("sans lecture, on notifie plutot que de se taire",
                Fins.delaiAvantDeSonner(null, -1) == 0, "");
        verifie("une phase vide compte comme pas de lecture",
                Fins.delaiAvantDeSonner("", 20) == 0, "");

        // --- l'age du releve compte ---
        long maintenant = 1796232000000L;
        verifie("la fin se compte depuis l'heure de la lecture, pas depuis maintenant",
                Fins.finPrevue(maintenant - 14 * m, 30, maintenant) == maintenant + 16 * m, "");
        verifie("une lecture sans heure compte depuis maintenant",
                Fins.finPrevue(0, 30, maintenant) == maintenant + 30 * m, "");
        verifie("une lecture datee du futur aussi",
                Fins.finPrevue(maintenant + 5 * m, 30, maintenant) == maintenant + 30 * m, "");
        d = Fins.delaiAvantDeSonner("printing", 12, maintenant - 10 * m, maintenant);
        verifie("un releve de dix minutes qui dit douze minutes veut dire deux",
                d == 2 * m, String.valueOf(d));
        d = Fins.delaiAvantDeSonner("printing", 12, maintenant - 11 * m, maintenant);
        verifie("et jamais moins de deux minutes", d == Fins.REPOS_MIN, String.valueOf(d));
        verifie("une machine finie sonne quel que soit l'age du releve",
                Fins.delaiAvantDeSonner("finished", 0, maintenant - 10 * m, maintenant) == 0, "");

        // --- la meme panne, lue sur place ou relayee par le Pi ---
        verifie("le code seul et le texte du Pi sont la meme panne",
                Fins.memeErreur("Panne 0700_2000_0002_0001",
                        "Le filament de l'AMS A est epuise. (0700_2000_0002_0001)"), "");
        verifie("print_error aussi, ecrit avec ou sans tiret bas",
                Fins.memeErreur("Erreur d'impression 0700801A", "Bobine vide (0700_801A)"), "");
        verifie("deux pannes differentes restent differentes",
                !Fins.memeErreur("Panne 0700_2000_0002_0001", "Panne 0300_0D00_0001_0001"), "");
        verifie("une premiere panne n'est la meme que rien",
                !Fins.memeErreur("Panne 0700_2000_0002_0001", ""), "");

        System.out.println();
        System.out.println("==============================");
        if (ratees == 0) {
            System.out.println("Tout est passé (" + passes + " vérifications).");
        } else {
            System.out.println(ratees + " échec(s) sur " + (passes + ratees) + ".");
            System.exit(1);
        }
    }
}
