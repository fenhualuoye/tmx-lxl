import java.io.*;
import java.nio.charset.StandardCharsets;
import org.springframework.security.crypto.bcrypt.BCrypt;
public final class HashAdmin {
    public static void main(String[] args) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8));
        for (String value; (value=in.readLine())!=null;) {
            if (value.length()<12 || value.length()>20) throw new IllegalArgumentException("Invalid password length");
            System.out.println(BCrypt.hashpw(value,BCrypt.gensalt(11)));
        }
    }
}
