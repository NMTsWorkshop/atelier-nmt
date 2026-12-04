# -*- coding: utf-8 -*-
"""python3 test/ftp_bambu_test.py — l'envoi FTPS contre un vrai serveur réglé
comme ceux des Bambu : vsftpd, TLS implicite, et surtout la reprise de
session TLS obligatoire sur le canal de données (require_ssl_reuse).

Sans cette reprise, le serveur répond « 522 SSL connection failed: session
reuse required » : l'identification passe, le fichier non. C'est ce qui
empêchait tout envoi sur les Bambu, et le message parlait de pare-feu.

Il faut vsftpd (apt install vsftpd) et les droits root pour créer
l'utilisateur bblp ; sans eux, le test se dit sauté."""
import io, os, shutil, subprocess, sys, tempfile, time

ICI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ICI, "..", "relais"))
import biblio  # noqa: E402

if not shutil.which("vsftpd") or os.geteuid() != 0:
    print("sauté : il faut vsftpd et root")
    sys.exit(0)

d = tempfile.mkdtemp()
os.chmod(d, 0o755)          # bblp doit pouvoir traverser jusqu'à sa racine
racine = os.path.join(d, "racine")
os.makedirs(racine)
os.makedirs("/var/run/vsftpd/empty", exist_ok=True)
subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout",
                d + "/cle.pem", "-out", d + "/cert.pem", "-days", "1", "-subj", "/CN=bambu"],
               check=True, capture_output=True)
subprocess.run(["useradd", "-M", "-d", racine, "bblp"], capture_output=True)
subprocess.run(["chpasswd"], input=b"bblp:codetest1", check=True)
shutil.chown(racine, "bblp")
port = 9991
with open(d + "/vs.conf", "w") as f:
    f.write("""listen=YES
listen_port=%d
anonymous_enable=NO
local_enable=YES
write_enable=YES
local_root=%s
allow_writeable_chroot=YES
chroot_local_user=YES
ssl_enable=YES
implicit_ssl=YES
require_ssl_reuse=YES
force_local_logins_ssl=YES
force_local_data_ssl=YES
rsa_cert_file=%s/cert.pem
rsa_private_key_file=%s/cle.pem
pasv_enable=YES
pasv_min_port=41000
pasv_max_port=41100
pasv_address=127.0.0.1
seccomp_sandbox=NO
background=NO
pam_service_name=vsftpd
secure_chroot_dir=/var/run/vsftpd/empty
""" % (port, racine, d, d))
serveur = subprocess.Popen(["vsftpd", d + "/vs.conf"])
time.sleep(1)
try:
    ftp = biblio._FtpImplicite(context=biblio._contexte_bambu(False))
    ftp.connect("127.0.0.1", port, timeout=8)
    ftp.login("bblp", "codetest1")
    ftp.prot_p()
    ftp.set_pasv(True)
    donnees = os.urandom(3 * 1024 * 1024)
    vus = [0]
    ftp.storbinary("STOR casque.gcode.3mf", io.BytesIO(donnees), blocksize=65536,
                   callback=lambda b: vus.__setitem__(0, vus[0] + len(b)))
    liste = ftp.nlst()
    ftp.close()
    recu = open(os.path.join(racine, "casque.gcode.3mf"), "rb").read()
    assert recu == donnees, "fichier abîmé : %d octets sur %d" % (len(recu), len(donnees))
    assert vus[0] == len(donnees), "compteur faux"
    assert "casque.gcode.3mf" in liste, liste
    print("ftp bambu : envoi de 3 Mo complet, session TLS reprise, liste lue — ok")
finally:
    serveur.terminate()
