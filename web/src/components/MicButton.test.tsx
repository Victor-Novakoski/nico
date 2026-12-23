import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MicButton } from "./MicButton";

class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported = (t: string) => t === "audio/webm;codecs=opus";
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(
    public stream: MediaStream,
    public options?: { mimeType?: string },
  ) {
    FakeRecorder.instances.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["abc"]) });
    this.onstop?.();
  }
}

const stopTrack = vi.fn();

function mockMic() {
  const getUserMedia = vi.fn(() =>
    Promise.resolve({ getTracks: () => [{ stop: stopTrack }] }),
  );
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia },
    configurable: true,
  });
  return getUserMedia;
}

function mockFetch() {
  const fn = vi.fn(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({ understood: true, drafts: [], transcript: "x" }),
        { status: 200 },
      ),
    ),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => {
  FakeRecorder.instances = [];
  stopTrack.mockClear();
  vi.stubGlobal("MediaRecorder", FakeRecorder);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("MicButton", () => {
  it.each([null, "  "])(
    "sem transcrição (%j) avisa e não mexe na tela",
    async (transcript) => {
      mockMic();
      const reply = { understood: false, drafts: [], fallback: "form" };
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve(
            new Response(JSON.stringify({ ...reply, transcript }), {
              status: 200,
            }),
          ),
        ),
      );
      const onResult = vi.fn();
      render(<MicButton onResult={onResult} />);
      const btn = screen.getByRole("button", { name: "Segure para falar" });
      await act(async () => {
        fireEvent.pointerDown(btn);
      });
      await act(async () => {
        fireEvent.pointerUp(btn);
      });
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /não consegui transformar em texto/,
      );
      expect(onResult).not.toHaveBeenCalled();
    },
  );

  it("segura, solta e envia o áudio", async () => {
    mockMic();
    const fetchFn = mockFetch();
    const onResult = vi.fn();
    render(<MicButton onResult={onResult} />);
    const btn = screen.getByRole("button", { name: "Segure para falar" });
    await act(async () => {
      fireEvent.pointerDown(btn);
    });
    expect(FakeRecorder.instances[0].options?.mimeType).toBe(
      "audio/webm;codecs=opus",
    );
    await act(async () => {
      fireEvent.pointerUp(btn);
    });
    await vi.waitFor(() => expect(onResult).toHaveBeenCalled());
    const [path, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(path).toBe("/api/drafts/audio");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("file")).toBeInstanceOf(Blob);
    expect(onResult.mock.calls[0][0].transcript).toBe("x");
    expect(stopTrack).toHaveBeenCalled();
  });

  it("segurar não abre o menu do navegador e o botão direito não grava", async () => {
    const getUserMedia = mockMic();
    render(<MicButton onResult={vi.fn()} />);
    const btn = screen.getByRole("button", { name: "Segure para falar" });
    // fireEvent devolve false quando o evento foi cancelado.
    expect(fireEvent.contextMenu(btn)).toBe(false);
    await act(async () => {
      fireEvent.pointerDown(btn, { button: 2 });
    });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("para sozinho em 60 s", async () => {
    vi.useFakeTimers();
    mockMic();
    mockFetch();
    render(<MicButton onResult={vi.fn()} />);
    await act(async () => {
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Segure para falar" }),
      );
    });
    expect(FakeRecorder.instances[0].state).toBe("recording");
    act(() => {
      vi.advanceTimersByTime(59_000);
    });
    expect(FakeRecorder.instances[0].state).toBe("recording");
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(FakeRecorder.instances[0].state).toBe("inactive");
    expect(stopTrack).toHaveBeenCalled();
  });

  it("mostra mensagem se a permissão for negada", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: vi.fn(() => Promise.reject(new Error("no"))) },
      configurable: true,
    });
    render(<MicButton onResult={vi.fn()} />);
    await act(async () => {
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Segure para falar" }),
      );
    });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Sem acesso ao microfone",
    );
  });

  it("mostra mensagem sem suporte a MediaRecorder", async () => {
    vi.stubGlobal("MediaRecorder", undefined);
    render(<MicButton onResult={vi.fn()} />);
    await act(async () => {
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Segure para falar" }),
      );
    });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "não grava áudio",
    );
  });
});
