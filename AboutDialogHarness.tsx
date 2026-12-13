/**
 * A test-only entry that shows the About dialog open.
 *
 * The macOS application menu owns the real trigger for it now, and the test
 * runtime cannot invoke a menu item's callback across its boundary, so
 * `App.test.tsx` opens this entry to check the dialog's content and the ways
 * it closes. `App.tsx` stays the app's own entry.
 */

import { View, mount } from "nsh";
import { applyLocale, openAbout, palette } from "./src/state/appStore";
import AboutDialog from "./src/views/AboutDialog";

// The app's tests store zh-CN, so the dialog reads in the same language.
applyLocale("zh-CN");
openAbout();

mount(() => (
  <View style={{ flex: 1, backgroundColor: palette().background }}>
    <AboutDialog />
  </View>
));
