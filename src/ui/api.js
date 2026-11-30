const SESSION_KEY = "ck_session";
const SESSION_HOURS = 8;
const BUNDLE_DISCOUNT = 40;

function clearSession(expired = false) {
  try {
    localStorage.removeItem(SESSION_KEY);
    if (expired) localStorage.setItem("ck_expired", "1");
  } catch (error) {
    /* storage can be unavailable in private mode */
  }
  window.dispatchEvent(new Event("ck-auth"));
}

function session() {
  try {
    const value = JSON.parse(localStorage.getItem(SESSION_KEY));
    if (!value) return null;
    if (value.expires && Date.now() > value.expires) {
      clearSession(true);
      return null;
    }
    return value;
  } catch (error) {
    return null;
  }
}

function appendForm(form, key, value) {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) value.forEach((item) => form.append(key, item));
  else form.append(key, value);
}

async function api(name, payload = {}) {
  const hasFiles = payload.photos || payload.id_card;
  const options = { method: "POST", credentials: "include" };

  if (hasFiles) {
    const form = new FormData();
    Object.entries(payload).forEach(([key, value]) => appendForm(form, key, value));
    options.body = form;
  } else {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(payload);
  }

  const response = await fetch(`/api/action/${name}`, options);
  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = null;
  }

  if (response.status === 401) {
    // A 401 from login means bad credentials, not an expired session.
    if (name === "login") throw new Error((data && data.error) || "Wrong email or password.");
    clearSession(true);
    throw new Error("Your session expired. Please log in again.");
  }
  if (!response.ok) {
    throw new Error((data && data.error) || `Server error ${response.status}`);
  }

  if (name === "login") {
    try {
      localStorage.setItem(
        SESSION_KEY,
        JSON.stringify(Object.assign({ expires: Date.now() + SESSION_HOURS * 36e5 }, data))
      );
      localStorage.removeItem("ck_expired");
    } catch (error) {
      /* the page still works without storage */
    }
    window.dispatchEvent(new Event("ck-auth"));
  }
  if (name === "logout" || name === "deleteAccount") clearSession(false);
  return data;
}

export { api, session, BUNDLE_DISCOUNT };
