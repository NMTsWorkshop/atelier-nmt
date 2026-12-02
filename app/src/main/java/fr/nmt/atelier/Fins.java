package fr.nmt.atelier;

/**
 * La décision qu'une alarme de fin d'impression prend quand elle sonne :
 * notifier, ou se taire et redemander plus tard.
 *
 * Elle est isolée ici, sans rien d'Android autour, pour être vérifiable
 * d'un simple `java` — sans téléphone, sans réseau, sans machine. C'est le
 * genre d'erreur qui ne se voit qu'à l'usage, et qui coûte soit une
 * notification en avance, soit une notification jamais.
 */
final class Fins {

    /** Jamais moins de deux minutes : une machine bloquée à 100 % ferait
        sinon sonner l'alarme en boucle. */
    static final long REPOS_MIN = 2 * 60 * 1000L;

    /** Et jamais plus de six heures : une lecture farfelue ne doit pas
        repousser la notification à la semaine prochaine. */
    static final long REPOS_MAX = 6 * 60 * 60 * 1000L;

    private Fins() {
    }

    /**
     * @param phase ce que la machine dit de son état, ou null quand
     *              personne n'a répondu
     * @param reste les minutes restantes qu'elle annonce, -1 si inconnu
     * @return 0 pour notifier maintenant, sinon le délai en millisecondes
     *         avant de lui redemander
     */
    /**
     * L'heure de fin, comptée depuis l'heure où la machine a été lue.
     * Une lecture sans heure, ou datée du futur, compte depuis maintenant.
     */
    static long finPrevue(long lueA, long resteMin, long maintenant) {
        long base = (lueA > 0 && lueA <= maintenant) ? lueA : maintenant;
        return base + Math.max(0, resteMin) * 60000L;
    }

    /**
     * Comme delaiAvantDeSonner(phase, reste), mais en retirant l'âge de la
     * lecture : un relevé du Pi vieux de dix minutes qui annonce douze
     * minutes restantes veut dire deux, pas douze.
     */
    static long delaiAvantDeSonner(String phase, long reste, long lueA, long maintenant) {
        long brut = delaiAvantDeSonner(phase, reste);
        if (brut <= 0 || reste <= 0 || lueA <= 0 || lueA > maintenant) return brut;
        long dans = reste * 60000L - (maintenant - lueA);
        if (dans < REPOS_MIN) dans = REPOS_MIN;
        if (dans > REPOS_MAX) dans = REPOS_MAX;
        return dans;
    }

    private static final java.util.regex.Pattern CODE =
            java.util.regex.Pattern.compile("[0-9A-Fa-f]{4}[_-][0-9A-Fa-f]{4}(?:[_-][0-9A-Fa-f]{4}[_-][0-9A-Fa-f]{4})?|\\b[0-9A-Fa-f]{8}\\b");

    /** Le code d'une erreur, en majuscules et avec des « _ », ou le texte. */
    static String codeErreur(String texte) {
        if (texte == null) return "";
        java.util.regex.Matcher m = CODE.matcher(texte);
        String dernier = null;
        while (m.find()) dernier = m.group();
        if (dernier == null) return texte.trim();
        String c = dernier.toUpperCase().replace('-', '_');
        if (c.length() == 8) c = c.substring(0, 4) + "_" + c.substring(4);
        return c;
    }

    static boolean memeErreur(String a, String b) {
        if (a == null || b == null || b.length() == 0) return false;
        return codeErreur(a).equals(codeErreur(b));
    }

    static long delaiAvantDeSonner(String phase, long reste) {
        /* Aucune lecture : on notifie, comme avant d'avoir cette
           vérification. Une notification un peu tôt vaut mieux qu'une
           notification jamais. */
        if (phase == null || phase.length() == 0) return 0;

        /* « paused » compte comme en cours : un changement de filament au
           milieu d'un plateau n'est pas une fin d'impression. */
        if (!"printing".equals(phase) && !"paused".equals(phase)) return 0;

        long dans = reste > 0 ? reste * 60000L : 0;
        if (dans < REPOS_MIN) dans = REPOS_MIN;
        if (dans > REPOS_MAX) dans = REPOS_MAX;
        return dans;
    }
}
