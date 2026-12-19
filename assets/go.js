// Used only by the share preview page (/s). Chat apps and social sites do not run scripts, so
// they stay on that page and read its preview tags. Real visitors are sent on to the app here.
(() => {
  "use strict";
  const from = new URLSearchParams(location.search);
  const to = new URLSearchParams();
  for (const key of ["t", "a", "f", "v"]) {
    const value = from.get(key);
    if (value) to.set(key, value);
  }
  location.replace(to.has("t") ? `/?${to}` : "/");
})();
