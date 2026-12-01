package dev.nsgo.pideckv2.runtime;

import android.content.Context;
import java.util.Locale;
import org.json.JSONObject;

// The companion uses Android resources. The local APK builder embeds the same
// catalog here, avoiding disk reads on notification and view callbacks.
final class RuntimeText {
    private static final String EMBEDDED = "{}";
    private static volatile JSONObject catalogs;
    static String get(Context context, String key, Object... args) {
        int resource = context.getResources().getIdentifier(key, "string", context.getPackageName());
        if (resource != 0) return context.getString(resource, args);
        try {
            if (catalogs == null) catalogs = new JSONObject(EMBEDDED);
            String language = context.getResources().getConfiguration().getLocales().get(0).getLanguage();
            JSONObject localized = catalogs.optJSONObject(language);
            String pattern = localized == null ? "" : localized.optString(key);
            if (pattern.isEmpty()) pattern = catalogs.getJSONObject("en").getString(key);
            return args.length == 0 ? pattern : String.format(Locale.getDefault(), pattern, args);
        } catch (Exception unavailable) { return key; }
    }
}
