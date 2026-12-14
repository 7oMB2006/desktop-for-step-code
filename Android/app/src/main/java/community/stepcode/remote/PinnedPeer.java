package community.stepcode.remote;

import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.security.interfaces.ECPublicKey;
import java.security.interfaces.RSAPublicKey;
import java.util.Collection;
import java.util.List;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

final class PinnedPeer implements X509TrustManager {
    private final byte[] fingerprint;
    private final String address;

    private PinnedPeer(byte[] fingerprint, String address) {
        if (fingerprint.length != 32) throw new IllegalArgumentException("Invalid certificate fingerprint");
        this.fingerprint = fingerprint.clone();
        this.address = address;
    }

    static SSLSocketFactory sockets(byte[] fingerprint, String address) throws GeneralSecurityException {
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[]{new PinnedPeer(fingerprint, address)}, null);
        return context.getSocketFactory();
    }

    @Override public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
        if (chain == null || chain.length == 0) throw new CertificateException("Missing peer certificate");
        X509Certificate leaf = chain[0];
        leaf.checkValidity();
        try {
            if (!MessageDigest.isEqual(fingerprint, MessageDigest.getInstance("SHA-256").digest(leaf.getEncoded()))) {
                throw new CertificateException("Peer fingerprint does not match");
            }
        } catch (NoSuchAlgorithmException error) {
            throw new CertificateException("Cannot verify peer fingerprint", error);
        }
        List<String> purpose = leaf.getExtendedKeyUsage();
        boolean[] usage = leaf.getKeyUsage();
        if (leaf.getBasicConstraints() >= 0 || purpose != null && !purpose.contains("1.3.6.1.5.5.7.3.1")
                || usage != null && (usage.length == 0 || !usage[0])) {
            throw new CertificateException("Not a TLS server leaf certificate");
        }
        var key = leaf.getPublicKey();
        if (!(key instanceof RSAPublicKey rsa && rsa.getModulus().bitLength() >= 2048)
                && !(key instanceof ECPublicKey ec && ec.getParams().getOrder().bitLength() >= 256)) {
            throw new CertificateException("Unsupported peer key");
        }
        Collection<List<?>> names = leaf.getSubjectAlternativeNames();
        if (names == null || names.stream().noneMatch(name -> name.size() == 2
                && Integer.valueOf(7).equals(name.get(0)) && address.equals(name.get(1)))) {
            throw new CertificateException("Peer certificate does not cover the LAN address");
        }
    }

    @Override public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
        throw new CertificateException("Client certificates are not used");
    }

    @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
}
