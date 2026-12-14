package community.stepcode.remote;

import java.net.URI;
import java.util.regex.Pattern;

final class PairingOffer {
    private static final String OCTET = "(?:0|[1-9][0-9]{0,2})";
    private static final Pattern ORIGIN = Pattern.compile(
            "https://(" + OCTET + "(?:\\." + OCTET + "){3}):([1-9][0-9]{0,4})");
    final URI origin;
    final byte[] fingerprint;
    final String code;

    private PairingOffer(URI origin, byte[] fingerprint, String code) {
        this.origin = origin;
        this.fingerprint = fingerprint;
        this.code = code;
    }

    static PairingOffer parse(String scanned) {
        if (scanned == null || scanned.length() > 160) throw invalid();
        String[] fields = scanned.split("\n", -1);
        if (fields.length != 4 || !fields[0].equals("DFSC-ANDROID/1")
                || !fields[3].matches("[1-9][0-9]{5}")) throw invalid();
        var origin = ORIGIN.matcher(fields[1]);
        if (!origin.matches() || !isPrivateAddress(origin.group(1))) throw invalid();
        int port = Integer.parseInt(origin.group(2));
        if (port < 1024 || port > 65535) throw invalid();
        return new PairingOffer(URI.create(fields[1]), fingerprint(fields[2]), fields[3]);
    }

    static byte[] fingerprint(String hex) {
        if (hex == null || !hex.matches("[0-9A-F]{64}")) throw invalid();
        byte[] result = new byte[32];
        for (int i = 0; i < result.length; i++) {
            result[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        return result;
    }

    private static boolean isPrivateAddress(String host) {
        String[] octets = host.split("\\.");
        for (String octet : octets) if (Integer.parseInt(octet) > 255) return false;
        int a = Integer.parseInt(octets[0]), b = Integer.parseInt(octets[1]);
        return a == 10 || a == 172 && b >= 16 && b <= 31 || a == 192 && b == 168;
    }

    private static IllegalArgumentException invalid() {
        return new IllegalArgumentException("Invalid DFSC Android pairing code");
    }
}
