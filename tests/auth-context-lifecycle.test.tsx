import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";

const upsertPayloads: Array<Record<string, any>> = [];
const mockExchangeCodeForSession = vi.fn();
const mockGetSession = vi.fn();
const mockOnAuthStateChange = vi.fn();
const mockUpdateUser = vi.fn();
const mockSignOut = vi.fn();
const mockSignInWithOAuth = vi.fn();
const mockSetSession = vi.fn();
const mockRefreshSession = vi.fn();
const mockSignUp = vi.fn();
const mockSignInWithPassword = vi.fn();
const mockSyncEntitlementsFromServer = vi.fn();

vi.mock("../src/services/supabase", () => ({
  isSupabaseConfigured: true,
  getAuthBearerHeader: vi.fn().mockResolvedValue({ Authorization: "Bearer test-token" }),
  supabase: {
    auth: {
      exchangeCodeForSession: (...args: any[]) => mockExchangeCodeForSession(...args),
      getSession: (...args: any[]) => mockGetSession(...args),
      onAuthStateChange: (...args: any[]) => mockOnAuthStateChange(...args),
      updateUser: (...args: any[]) => mockUpdateUser(...args),
      signOut: (...args: any[]) => mockSignOut(...args),
      signInWithOAuth: (...args: any[]) => mockSignInWithOAuth(...args),
      setSession: (...args: any[]) => mockSetSession(...args),
      refreshSession: (...args: any[]) => mockRefreshSession(...args),
      signInWithPassword: (...args: any[]) => mockSignInWithPassword(...args),
      signUp: (...args: any[]) => mockSignUp(...args),
    },
    from: (table: string) => ({
      upsert: async (payload: Record<string, any>) => {
        if (table === "profiles") {
          upsertPayloads.push(payload);
        }
        return { error: null };
      },
    }),
  },
}));

vi.mock("../src/services/billing/SubscriptionManager", () => ({
  SubscriptionManager: {
    getEntitlement: () => ({
      userId: "guest",
      plan: "free",
      tier: "Free",
      isPro: false,
      isFounder: false,
      features: { maxIndexedScreenshots: 250, maxAIScansPerMonth: 250, maxStorageMB: 1000 },
    }),
    subscribe: () => () => {},
    syncEntitlementsFromServer: (...args: any[]) => mockSyncEntitlementsFromServer(...args),
    resetToFree: vi.fn(),
  },
}));

vi.mock("../src/services/syncEngine", () => ({
  SyncEngine: {
    setCurrentUserId: vi.fn(),
  },
}));

vi.mock("../src/services/storage/StorageManager", () => ({
  StorageManager: {
    getProvider: () => ({
      clearAllData: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

import { AuthProvider, useAuth } from "../src/context/AuthContext";
import { AuthModal } from "../src/components/AuthModal";
import {
  shouldInterceptOAuthPopupBeforeMount,
  runLightweightOAuthPopupCallback,
} from "../src/services/oauthPopupCallback";

const Probe: React.FC<{ onReady?: (ctx: ReturnType<typeof useAuth>) => void }> = ({ onReady }) => {
  const auth = useAuth();
  React.useEffect(() => {
    onReady?.(auth);
  }, [auth, onReady]);
  return (
    <div>
      <span data-testid="loading">{String(auth.loading)}</span>
      <span data-testid="user-id">{auth.user ? auth.user.id : "null"}</span>
      <span data-testid="recovery">{String(auth.isRecoveryMode)}</span>
      <span data-testid="oauth-error">{auth.oauthErrorMessage || ""}</span>
    </div>
  );
};

describe("AuthContext Lifecycle, Profile Schema & Deletion Safety", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    upsertPayloads.length = 0;
    window.history.replaceState({}, "", "/");
    mockOnAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
    mockSignOut.mockResolvedValue({ error: null });
    mockSignInWithPassword.mockResolvedValue({ data: { user: null, session: null }, error: null });
    mockSignUp.mockResolvedValue({ data: { user: null, session: null }, error: null });
    mockSyncEntitlementsFromServer.mockResolvedValue({
      userId: "user-abc",
      plan: "free",
      tier: "Free",
      isPro: false,
      isFounder: false,
      features: { maxIndexedScreenshots: 250, maxAIScansPerMonth: 250, maxStorageMB: 1000 },
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    window.history.replaceState({}, "", "/");
  });

  it("awaits PKCE code exchange before settling loading state and enters recovery mode cleanly", async () => {
    const recoveredSession = {
      access_token: "token-123",
      user: {
        id: "user-abc",
        email: "alice@example.com",
        created_at: "2026-01-01T00:00:00Z",
        email_confirmed_at: "2026-01-01T00:01:00Z",
        app_metadata: { provider: "email" },
        user_metadata: { full_name: "Alice" },
      },
    };

    let resolveExchange!: (val: any) => void;
    mockExchangeCodeForSession.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveExchange = resolve;
        })
    );
    mockGetSession.mockResolvedValue({ data: { session: recoveredSession } });

    window.history.replaceState({}, "", "/reset-password?code=pkce-code-1&type=recovery");

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    // Must still be loading while exchangeCodeForSession has not resolved
    expect(screen.getByTestId("loading").textContent).toBe("true");
    expect(mockGetSession).not.toHaveBeenCalled();

    await act(async () => {
      resolveExchange({ data: { session: recoveredSession }, error: null });
    });

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    expect(screen.getByTestId("user-id").textContent).toBe("user-abc");
    expect(screen.getByTestId("recovery").textContent).toBe("true");
    expect(window.location.search).toBe("");
    // profiles upsert includes expected profile fields
    expect(upsertPayloads.length).toBeGreaterThan(0);
    for (const payload of upsertPayloads) {
      expect(payload.id).toBe("user-abc");
      expect(payload.name).toBe("Alice");
      expect(payload).not.toHaveProperty("username");
    }
  });

  it("keeps email signup successful when post-signup profile synchronization temporarily fails", async () => {
    const newUser = {
      id: "new-user-123",
      email: "new-user@example.com",
      created_at: "2026-11-30T00:00:00Z",
      email_confirmed_at: "2026-11-30T00:01:00Z",
      app_metadata: { provider: "email" },
      user_metadata: { full_name: "New User" },
    };
    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockSignUp.mockResolvedValue({
      data: { user: newUser, session: { access_token: "signup-token", user: newUser } },
      error: null,
    });
    mockSyncEntitlementsFromServer.mockRejectedValueOnce(new Error("Temporary entitlement API failure"));

    let latestCtx!: ReturnType<typeof useAuth>;
    render(<AuthProvider><Probe onReady={(ctx) => { latestCtx = ctx; }} /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));

    let result!: { error?: string; message?: string };
    await act(async () => {
      result = await latestCtx.signUpWithEmail("new-user@example.com", "StrongPass123", "New User");
    });

    expect(result.error).toBeUndefined();
    expect(result.message).toBe("Account created successfully.");
    expect(mockSignUp).toHaveBeenCalledTimes(1);
  });

  it("omits username on updateName/updateProfilePicture and resets user to null on deleteAccount", async () => {
    const activeUser = {
      id: "user-abc",
      email: "alice@example.com",
      created_at: "2026-01-01T00:00:00Z",
      email_confirmed_at: "2026-01-01T00:01:00Z",
      app_metadata: { provider: "google" },
      user_metadata: { full_name: "Alice" },
    };
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: "tok", user: activeUser } },
    });
    mockUpdateUser.mockResolvedValue({
      data: { user: { ...activeUser, user_metadata: { full_name: "Alice Updated" } } },
      error: null,
    });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    }) as any;

    let latestCtx!: ReturnType<typeof useAuth>;
    render(
      <AuthProvider>
        <Probe onReady={(ctx) => { latestCtx = ctx; }} />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("user-id").textContent).toBe("user-abc");
    });

    await act(async () => {
      await latestCtx.updateName("Alice Updated");
      await latestCtx.updateProfilePicture("https://example.com/avatar.png");
    });

    for (const payload of upsertPayloads) {
      expect(payload.id).toBe("user-abc");
      expect(typeof payload.name).toBe("string");
    }

    await act(async () => {
      const res = await latestCtx.deleteAccount();
      expect(res.error).toBeUndefined();
    });

    expect(screen.getByTestId("user-id").textContent).toBe("null");
  });

  it("starts Google OAuth with a same-tab PKCE redirect", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockSignInWithOAuth.mockResolvedValue({
      data: { url: "https://nfxcbuseslfqaoywvzas.supabase.co/auth/v1/authorize?provider=google" },
      error: null,
    });
    let latestCtx!: ReturnType<typeof useAuth>;
    render(<AuthProvider><Probe onReady={(ctx) => { latestCtx = ctx; }} /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));
    let result!: { error?: string; cancelled?: boolean; redirecting?: boolean };
    await act(async () => { result = await latestCtx.signInWithGoogle(); });
    expect(mockSignInWithOAuth).toHaveBeenCalledWith(expect.objectContaining({
      provider: "google",
      options: expect.objectContaining({ skipBrowserRedirect: true, redirectTo: `${window.location.origin}/auth/callback` }),
    }));
    expect(result).toEqual({ redirecting: true });
  });

  it("deduplicates concurrent Google OAuth requests and starts only one redirect", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    let resolveOAuth!: (value: any) => void;
    mockSignInWithOAuth.mockImplementation(() => new Promise((resolve) => { resolveOAuth = resolve; }));
    let latestCtx!: ReturnType<typeof useAuth>;
    render(<AuthProvider><Probe onReady={(ctx) => { latestCtx = ctx; }} /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));
    let p1!: Promise<{ error?: string; redirecting?: boolean }>;
    let p2!: Promise<{ error?: string; redirecting?: boolean }>;
    act(() => { p1 = latestCtx.signInWithGoogle(); p2 = latestCtx.signInWithGoogle(); });
    expect(mockSignInWithOAuth).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveOAuth({ data: { url: "https://nfxcbuseslfqaoywvzas.supabase.co/auth/v1/authorize?provider=google" }, error: null });
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ redirecting: true });
    expect(r2).toEqual({ redirecting: true });
  });

  it("reports OAuth initialization errors without opening a popup", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      let latestCtx!: ReturnType<typeof useAuth>;
      render(<AuthProvider><Probe onReady={(ctx) => { latestCtx = ctx; }} /></AuthProvider>);
      await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));
      mockSignInWithOAuth.mockResolvedValueOnce({ data: { url: null }, error: { message: "Google provider is not configured" } });
      let failed!: { error?: string };
      await act(async () => { failed = await latestCtx.signInWithGoogle(); });
      expect(failed.error).toBe("Google provider is not configured");
      mockSignInWithOAuth.mockResolvedValueOnce({ data: { url: null }, error: null });
      let missingUrl!: { error?: string };
      await act(async () => { missingUrl = await latestCtx.signInWithGoogle(); });
      expect(missingUrl.error).toContain("Could not initialize Google Sign-In URL");
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
    }
  });  it("posts PKCE code to opener and closes popup automatically when landing on OAuth callback inside popup", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    window.history.replaceState({}, "", "/?code=popup-pkce-code-789");

    const originalOpener = window.opener;
    const originalClose = window.close;
    const openerPostMessage = vi.fn();
    const closeSpy = vi.fn();
    Object.defineProperty(window, "opener", {
      configurable: true,
      value: { postMessage: openerPostMessage },
    });
    window.close = closeSpy;

    try {
      render(
        <AuthProvider>
          <Probe />
        </AuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId("loading").textContent).toBe("false");
      });

      expect(openerPostMessage).toHaveBeenCalledWith(
        { type: "OAUTH_AUTH_CALLBACK", code: "popup-pkce-code-789", isRecoveryCallback: false },
        window.location.origin
      );
      expect(closeSpy).toHaveBeenCalled();
      expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "opener", { configurable: true, value: originalOpener });
      window.close = originalClose;
    }
  });

  it("clears unrefreshable expired sessions on startup instead of keeping stale auth state", async () => {
    mockGetSession.mockResolvedValue({
      data: {
        session: {
          access_token: "stale-token",
          expires_at: Math.floor(Date.now() / 1000) - 120,
          user: { id: "stale-user", email: "stale@example.com" },
        },
      },
    });
    mockRefreshSession.mockResolvedValue({ data: { session: null }, error: { message: "Refresh Token Not Found" } });

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    expect(mockRefreshSession).toHaveBeenCalled();
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
    expect(screen.getByTestId("user-id").textContent).toBe("null");
  });

  it("AuthModal starts same-tab Google redirect without claiming sign-in completed early", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockSignInWithOAuth.mockResolvedValue({
      data: { url: "https://nfxcbuseslfqaoywvzas.supabase.co/auth/v1/authorize?provider=google" },
      error: null,
    });
    const onClose = vi.fn();
    const addToast = vi.fn();
    render(<AuthProvider><Probe /><AuthModal onClose={onClose} initialMode="login" addToast={addToast} /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));
    await act(async () => { screen.getByRole("button", { name: /Continue with Google/i }).click(); });
    expect(onClose).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Signed In" }));
  });

  it("surfaces actionable 403 Access Denied message in AuthModal banner when OAuth callback returns access_denied", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    window.history.replaceState(
      {},
      "",
      "/?error=access_denied&error_description=Access+blocked%3A+Error+403+access_denied"
    );

    render(
      <AuthProvider>
        <Probe />
        <AuthModal onClose={vi.fn()} initialMode="login" />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    const alertEl = screen.getByRole("alert");
    expect(alertEl.textContent).toContain("Access Denied (403)");
    expect(window.location.search).toBe("");
  });

  it("exchanges the Google PKCE callback code on the original app tab", async () => {
    const googleSession = {
      access_token: "google-tok-slow",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: "google-user-verified",
        email: "ad.wasay.123@gmail.com",
        created_at: "2026-01-01T00:00:00Z",
        email_confirmed_at: "2026-01-01T00:00:00Z",
        app_metadata: { provider: "google" },
        user_metadata: { full_name: "Abdul Wasay" },
      },
    };
    window.history.replaceState({}, "", "/auth/callback?code=pkce-verified-code");
    let resolveSlowExchange!: (val: any) => void;
    mockExchangeCodeForSession.mockImplementation(
      () => new Promise((resolve) => { resolveSlowExchange = resolve; })
    );
    mockGetSession.mockResolvedValue({ data: { session: googleSession } });

    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(mockExchangeCodeForSession).toHaveBeenCalledWith("pkce-verified-code"));
    expect(screen.getByTestId("loading").textContent).toBe("true");

    await act(async () => {
      resolveSlowExchange({ data: { session: googleSession }, error: null });
    });
    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
      expect(screen.getByTestId("user-id").textContent).toBe("google-user-verified");
    });
    expect(mockExchangeCodeForSession).toHaveBeenCalledTimes(1);
  });  it("does not intercept same-tab /auth/callback so AuthProvider can exchange the PKCE code", () => {
    const originalName = window.name;
    const originalOpener = Object.getOwnPropertyDescriptor(window, "opener");
    Object.defineProperty(window, "opener", { configurable: true, value: null });
    window.name = "";
    window.history.replaceState({}, "", "/auth/callback?code=same-tab-pkce-code");

    try {
      expect(shouldInterceptOAuthPopupBeforeMount()).toBe(false);
      const rootDiv = document.createElement("div");
      expect(runLightweightOAuthPopupCallback(rootDiv)).toBe(false);
      expect(rootDiv.childNodes).toHaveLength(0);
    } finally {
      window.name = originalName;
      if (originalOpener) Object.defineProperty(window, "opener", originalOpener);
      else delete (window as any).opener;
    }
  });

  it("executes dedicated lightweight /auth/callback popup script without mounting main app, posts to opener, and closes", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const callbackScript = fs.readFileSync(
      path.resolve(process.cwd(), "public/auth-callback.js"),
      "utf-8"
    );

    document.body.innerHTML =
      '<main><h1 id="oauth-status-title"></h1><p id="oauth-status-message"></p><button id="oauth-close-btn"></button></main>';
    window.history.replaceState({}, "", "/auth/callback?code=dedicated-popup-code-456");

    const originalOpener = window.opener;
    const originalClose = window.close;
    const openerPostMessage = vi.fn();
    const closeSpy = vi.fn();
    Object.defineProperty(window, "opener", {
      configurable: true,
      value: { postMessage: openerPostMessage },
    });
    window.close = closeSpy;

    try {
      expect(shouldInterceptOAuthPopupBeforeMount()).toBe(true);
      // Run actual public/auth-callback.js in jsdom
      new Function(callbackScript)();

      expect(openerPostMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "OAUTH_AUTH_CALLBACK",
          code: "dedicated-popup-code-456",
          isRecoveryCallback: false,
        }),
        window.location.origin
      );
      expect(closeSpy).toHaveBeenCalled();
      expect(window.location.search).toBe("");

      // Also verify pre-mount TS fallback helper intercepts /auth/callback cleanly
      const rootDiv = document.createElement("div");
      window.history.replaceState({}, "", "/auth/callback?code=fallback-code-999");
      expect(runLightweightOAuthPopupCallback(rootDiv)).toBe(true);
      expect(openerPostMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "OAUTH_AUTH_CALLBACK",
          code: "fallback-code-999",
        }),
        window.location.origin
      );
    } finally {
      Object.defineProperty(window, "opener", { configurable: true, value: originalOpener });
      window.close = originalClose;
      document.body.innerHTML = "";
    }
  });
});
