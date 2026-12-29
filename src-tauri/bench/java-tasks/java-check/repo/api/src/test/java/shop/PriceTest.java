package shop;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;

class PriceTest {
    @Test
    void zero() {
        assertEquals(0, Price.total(0));
    }
}
