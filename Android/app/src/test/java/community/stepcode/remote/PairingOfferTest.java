package community.stepcode.remote;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import java.util.Arrays;
import java.util.Collections;
import org.junit.Test;

public final class PairingOfferTest {
    private static final String PIN = String.join("", Collections.nCopies(32, "AB"));
    private static final String ORIGIN = "https://192.168.20.3:58142";

    private static String qr(String origin, String pin, String code) {
        return "DFSC-ANDROID/1\n" + origin + "\n" + pin + "\n" + code;
    }

    @Test public void acceptsDesktopQr() {
        PairingOffer offer = PairingOffer.parse(qr(ORIGIN, PIN, "123456"));
        assertEquals(ORIGIN, offer.origin.toString());
        assertEquals("123456", offer.code);
        assertEquals(32, offer.fingerprint.length);
        for (byte b : offer.fingerprint) assertEquals(171, b & 0xff);
    }

    @Test public void rejectsBrowserQrAndNonCanonicalOrPublicTargets() {
        for (String origin : Arrays.asList("http://192.168.20.3:58142", "https://127.0.0.1:58142",
                "https://172.32.0.1:58142", "https://192.168.020.3:58142", ORIGIN + "/", ORIGIN + "\n",
                "https://192.168.20.3:443", "https://192.168.20.3:65536", "https://lan.example.test:58142",
                "https://10.0.0.256:58142", "https://[::1]:58142", ORIGIN + "?code=123456")) {
            assertThrows(origin, IllegalArgumentException.class, () -> PairingOffer.parse(qr(origin, PIN, "123456")));
        }
        for (String invalid : Arrays.asList(null, ORIGIN, qr(ORIGIN, PIN + "0", "123456"), qr(ORIGIN, PIN, "012345"),
                qr(ORIGIN, PIN.toLowerCase(java.util.Locale.ROOT), "123456"), qr(ORIGIN, PIN, "123456") + "\n",
                qr(ORIGIN, PIN, "123456").replace("ANDROID/1", "ANDROID/2"))) {
            assertThrows(IllegalArgumentException.class, () -> PairingOffer.parse(invalid));
        }
    }
}
