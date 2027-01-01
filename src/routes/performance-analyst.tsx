import { useEffect, useRef, useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { useAuth } from "@clerk/react";
import { toast } from "sonner";
import {
    Sparkles,
    Send,
    Square,
    RotateCcw,
    Loader2,
    CheckCircle2,
    AlertCircle,
    LayoutDashboard,
    Clock,
} from "lucide-react";
import { CustomBreadCrumb } from "@/components/ui/custom-breadcrumb";
import { Headings } from "@/components/ui/headings";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
    aiClient,
    type AnalystChatMessage,
    type AnalystToolTrace,
} from "@/lib/ai-client";
import { cn } from "@/lib/utils";

interface UiChatMessage extends AnalystChatMessage {
    id: string;
    toolsUsed?: AnalystToolTrace[];
    activeTools?: string[];
    latencyMs?: number;
    turns?: number;
    isStreaming?: boolean;
    isError?: boolean;
}

const SUGGESTED_PROMPTS = [
    "What was my last interview score?",
    "Compare my last three React interviews.",
    "What are my weakest technical topics?",
    "Have I improved in JavaScript over the last month?",
    "Which questions did I perform poorly on?",
    "What should I prepare next based on my previous interviews?",
];

const TOOL_LABELS: Record<string, string> = {
    get_interview_history: "Interview History",
    compare_interviews: "Session Comparison",
    get_weak_questions: "Weak Questions",
    get_topic_performance_summary: "Topic Breakdown",
    get_progress_over_time: "Progress Trend",
};

/**
 * Lightweight, XSS-safe Markdown formatter for analyst responses.
 * Renders headings, bullet/numbered lists, **bold**, and `code` cleanly as React elements.
 */
function renderInlineFormatting(text: string) {
    const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return tokens.map((token, idx) => {
        if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
            return (
                <strong key={idx} className="font-semibold text-[#1d1d1f] dark:text-white">
                    {token.slice(2, -2)}
                </strong>
            );
        }
        if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
            return (
                <code
                    key={idx}
                    className="px-1.5 py-0.5 rounded-md bg-neutral-200/70 dark:bg-neutral-800 text-[11px] font-mono text-[#1d1d1f] dark:text-[#f5f5f7]"
                >
                    {token.slice(1, -1)}
                </code>
            );
        }
        return <span key={idx}>{token}</span>;
    });
}

function FormattedAnalystText({ text }: { text: string }) {
    const lines = text.split(/\r?\n/);

    return (
        <div className="space-y-1.5">
            {lines.map((rawLine, index) => {
                const trimmed = rawLine.trim();
                if (!trimmed) {
                    return <div key={index} className="h-1.5" />;
                }

                // Headings (#, ##, ###)
                const headingMatch = trimmed.match(/^#{1,6}\s+(.*)$/);
                if (headingMatch) {
                    const cleanHeading = headingMatch[1].replace(/^\*\*(.*)\*\*$/, "$1");
                    return (
                        <h4
                            key={index}
                            className="text-xs sm:text-sm font-semibold text-[#1d1d1f] dark:text-white pt-2 first:pt-0"
                        >
                            {renderInlineFormatting(cleanHeading)}
                        </h4>
                    );
                }

                // Bullet points (* item or - item, including indented sub-bullets)
                const bulletMatch = rawLine.match(/^(\s*)[*-]\s+(.*)$/);
                if (bulletMatch) {
                    const isSubBullet = bulletMatch[1].length >= 2;
                    return (
                        <div
                            key={index}
                            className={cn(
                                "flex items-start gap-2",
                                isSubBullet ? "pl-5" : "pl-1"
                            )}
                        >
                            <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-[#86868b] shrink-0" />
                            <p className="flex-1">{renderInlineFormatting(bulletMatch[2])}</p>
                        </div>
                    );
                }

                // Numbered list items (1. item)
                const numberedMatch = rawLine.match(/^(\s*)(\d+)\.\s+(.*)$/);
                if (numberedMatch) {
                    return (
                        <div key={index} className="flex items-start gap-2 pl-1">
                            <span className="font-semibold text-[#86868b] shrink-0">
                                {numberedMatch[2]}.
                            </span>
                            <p className="flex-1">{renderInlineFormatting(numberedMatch[3])}</p>
                        </div>
                    );
                }

                // Standard paragraph line
                return <p key={index}>{renderInlineFormatting(trimmed)}</p>;
            })}
        </div>
    );
}

export const PerformanceAnalyst = () => {
    const { getToken } = useAuth();
    const [searchParams, setSearchParams] = useSearchParams();
    const [messages, setMessages] = useState<UiChatMessage[]>([]);
    const [input, setInput] = useState("");
    const [isLoading, setIsLoading] = useState(false);

    const bottomRef = useRef<HTMLDivElement | null>(null);
    const autoSentRef = useRef(false);

    const abortControllerRef = useRef<AbortController | null>(null);
    const handleStopStreaming = () => {
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        setIsLoading(false);
        setMessages((prev) =>
            prev.map((m) => (m.isStreaming ? { ...m, isStreaming: false, activeTools: [] } : m))
        );
    };
    useEffect(() => {
        bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [messages, isLoading]);

    const sendMessage = async (rawText: string) => {
        const trimmed = rawText.trim();
        if (!trimmed || isLoading) return;

        const now = Date.now();
        const userMsg: UiChatMessage = {
            id: `user_${now}`,
            role: "user",
            text: trimmed,
        };
        const assistantId = `model_${now + 1}`;
        const placeholderAssistant: UiChatMessage = {
            id: assistantId,
            role: "model",
            text: "",
            toolsUsed: [],
            activeTools: [],
            isStreaming: true,
        };

        const historyPayload: AnalystChatMessage[] = messages
            .filter((m) => !m.isError && m.text.trim().length > 0)
            .slice(-10)
            .map((m) => ({ role: m.role, text: m.text }));

        setMessages((prev) => [...prev, userMsg, placeholderAssistant]);
        setInput("");
        setIsLoading(true);

        const controller = new AbortController();
        abortControllerRef.current = controller;

        const updateAssistant = (updater: (msg: UiChatMessage) => UiChatMessage) => {
            setMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? updater(m) : m))
            );
        };

        try {
            const token = await getToken();
            await aiClient.askAnalystStream(
                { message: trimmed, history: historyPayload },
                token,
                {
                    onToolStart: (name) => {
                        updateAssistant((m) => ({
                            ...m,
                            activeTools: [...(m.activeTools ?? []), name],
                        }));
                    },
                    onToolEnd: (tool) => {
                        updateAssistant((m) => ({
                            ...m,
                            activeTools: (m.activeTools ?? []).filter((t) => t !== tool.name),
                            toolsUsed: [
                                ...(m.toolsUsed ?? []),
                                { name: tool.name, args: {}, ok: tool.ok, durationMs: tool.durationMs },
                            ],
                        }));
                    },
                    onToken: (chunkText) => {
                        updateAssistant((m) => ({
                            ...m,
                            text: m.text + chunkText,
                        }));
                    },
                    onDone: (doneData) => {
                        updateAssistant((m) => ({
                            ...m,
                            text: m.text || doneData.answer,
                            toolsUsed: doneData.toolsUsed,
                            activeTools: [],
                            latencyMs: doneData.meta.latencyMs,
                            turns: doneData.meta.turns,
                            isStreaming: false,
                        }));
                    },
                },
                controller.signal
            );
        } catch (error: any) {
            // User clicked Stop -> keep whatever text already streamed cleanly
            if (error?.name === "AbortError") {
                return;
            }

            const errMessage =
                error?.message || "Unable to analyze your interview data right now.";
            toast.error("Analyst Request Failed", { description: errMessage });

            updateAssistant((m) => ({
                ...m,
                text: m.text ? `${m.text}\n\n[Interrupted: ${errMessage}]` : errMessage,
                isError: !m.text,
                isStreaming: false,
                activeTools: [],
            }));
        } finally {
            updateAssistant((m) => (m.isStreaming ? { ...m, isStreaming: false, activeTools: [] } : m));
            abortControllerRef.current = null;
            setIsLoading(false);
        }
    };

    // Support deep-linking with ?q=... (e.g. from a Feedback Report page)
    useEffect(() => {
        const presetQuery = searchParams.get("q");
        if (presetQuery && !autoSentRef.current) {
            autoSentRef.current = true;
            setSearchParams({}, { replace: true });
            void sendMessage(presetQuery);
        }
    }, [searchParams, setSearchParams]);

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void sendMessage(input);
        }
    };

    const handleClearChat = () => {
        setMessages([]);
        setInput("");
    };

    return (
        <div className="w-full max-w-4xl mx-auto space-y-6 py-2">
            {/* Top Navigation */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <CustomBreadCrumb
                    breadCrumbPage="Performance Analyst"
                    breadCrumbItems={[{ label: "Interview Studio", link: "/generate" }]}
                />

                <div className="flex items-center gap-2">
                    {messages.length > 0 && (
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={isLoading}
                            onClick={handleClearChat}
                            className="rounded-full text-xs h-8 px-3 border-[#d2d2d7] dark:border-neutral-700 text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-neutral-100 dark:hover:bg-neutral-800 shadow-none flex items-center gap-1.5"
                        >
                            <RotateCcw className="w-3.5 h-3.5 text-[#86868b]" />
                            <span>New Thread</span>
                        </Button>
                    )}

                    <Button
                        size="sm"
                        variant="outline"
                        asChild
                        className="rounded-full text-xs h-8 px-3 border-[#d2d2d7] dark:border-neutral-700 text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-neutral-100 dark:hover:bg-neutral-800 shadow-none"
                    >
                        <Link to="/generate">
                            <LayoutDashboard className="w-3.5 h-3.5 mr-1 text-[#86868b]" />
                            Studio Dashboard
                        </Link>
                    </Button>
                </div>
            </div>

            {/* Header */}
            <Headings
                title="AI Performance Analyst"
                description="Ask natural questions about your past interviews, score trends, weak topics, and personalized next steps."
            />

            {/* Main Apple-Styled Chat Workspace */}
            <div className="rounded-3xl border border-[#d2d2d7]/70 dark:border-neutral-800 bg-white dark:bg-[#121215] shadow-[0_8px_30px_rgba(0,0,0,0.03)] flex flex-col min-h-[540px] max-h-[72vh] overflow-hidden">
                {/* Scrollable Message Feed */}
                <div className="flex-1 overflow-y-auto p-5 sm:p-7 space-y-5">
                    {messages.length === 0 ? (
                        /* Clean Empty State with Quick Prompt Chips */
                        <div className="h-full flex flex-col items-center justify-center text-center py-6 space-y-6">
                            <div className="w-12 h-12 rounded-2xl bg-[#f5f5f7] dark:bg-neutral-800 border border-[#d2d2d7]/60 dark:border-neutral-700 flex items-center justify-center text-[#1d1d1f] dark:text-white">
                                <Sparkles className="w-5 h-5" />
                            </div>

                            <div className="space-y-1.5 max-w-md">
                                <h2 className="text-base sm:text-lg font-semibold tracking-tight text-[#1d1d1f] dark:text-white">
                                    Grounded in your real interview history
                                </h2>
                                <p className="text-xs text-[#86868b] leading-relaxed">
                                    Select a prompt below or ask your own question. The analyst automatically
                                    queries your past scores, retakes, and topic breakdowns before responding.
                                </p>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full max-w-2xl pt-2">
                                {SUGGESTED_PROMPTS.map((prompt) => (
                                    <button
                                        key={prompt}
                                        type="button"
                                        disabled={isLoading}
                                        onClick={() => void sendMessage(prompt)}
                                        className="text-left text-xs px-4 py-3 rounded-2xl border border-[#d2d2d7]/70 dark:border-neutral-800 bg-[#fbfbfd] dark:bg-neutral-900/60 text-[#1d1d1f] dark:text-[#f5f5f7] hover:border-[#86868b] dark:hover:border-neutral-600 hover:bg-[#f5f5f7] dark:hover:bg-neutral-800/80 transition-all cursor-pointer"
                                    >
                                        {prompt}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <>
                            {messages.map((msg) => (
                                <div
                                    key={msg.id}
                                    className={cn(
                                        "flex flex-col gap-2",
                                        msg.role === "user" ? "items-end" : "items-start"
                                    )}
                                >
                                    <div
                                        className={cn(
                                            "max-w-[88%] sm:max-w-[80%] rounded-2xl px-4 py-3 text-xs sm:text-sm leading-relaxed",
                                            msg.role === "user"
                                                ? "bg-[#1d1d1f] text-white dark:bg-white dark:text-[#1d1d1f] rounded-br-md whitespace-pre-wrap"
                                                : msg.isError
                                                    ? "bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300 rounded-bl-md whitespace-pre-wrap"
                                                    : "bg-[#fbfbfd] dark:bg-neutral-900/80 border border-[#d2d2d7]/60 dark:border-neutral-800 text-[#1d1d1f] dark:text-[#f5f5f7] rounded-bl-md"
                                        )}
                                    >
                                        {msg.isError && (
                                            <div className="flex items-center gap-1.5 font-semibold mb-1 text-xs">
                                                <AlertCircle className="w-3.5 h-3.5" />
                                                <span>Request Error</span>
                                            </div>
                                        )}
                                        {msg.role === "model" && !msg.isError ? (
                                            msg.text ? (
                                                <div>
                                                    <FormattedAnalystText text={msg.text} />
                                                    {msg.isStreaming && (
                                                        <span className="inline-block w-1.5 h-3.5 bg-[#1d1d1f] dark:bg-white animate-pulse ml-1 align-middle rounded-xs" />
                                                    )}
                                                </div>
                                            ) : msg.isStreaming ? (
                                                <div className="flex items-center gap-2 text-xs text-[#86868b]">
                                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1d1d1f] dark:text-white" />
                                                    <span>
                                                        {msg.activeTools && msg.activeTools.length > 0
                                                            ? `Checking ${TOOL_LABELS[msg.activeTools[0]] ?? msg.activeTools[0]}...`
                                                            : "Analyzing your interview history..."}
                                                    </span>
                                                </div>
                                            ) : (
                                                <span className="text-xs italic text-[#86868b]">
                                                    Generation stopped.
                                                </span>
                                            )
                                        ) : (
                                            msg.text
                                        )}
                                    </div>

                                    {/* Tool-Activity Transparency Pills (Model turns only) */}
                                    {msg.role === "model" && !msg.isError && (
                                        <div className="flex items-center flex-wrap gap-1.5 px-1">
                                            {msg.toolsUsed && msg.toolsUsed.length > 0 && (
                                                <>
                                                    {msg.toolsUsed.map((tool, idx) => (
                                                        <span
                                                            key={`${msg.id}_tool_${idx}`}
                                                            className="inline-flex items-center gap-1 text-[10px] font-medium px-2.5 py-0.5 rounded-full bg-[#f5f5f7] dark:bg-neutral-800 text-[#86868b] dark:text-neutral-300 border border-[#d2d2d7]/50 dark:border-neutral-700/60"
                                                            title={`Tool: ${tool.name} (${tool.durationMs}ms)`}
                                                        >
                                                            <CheckCircle2
                                                                className={cn(
                                                                    "w-2.5 h-2.5",
                                                                    tool.ok ? "text-emerald-500" : "text-amber-500"
                                                                )}
                                                            />
                                                            <span>{TOOL_LABELS[tool.name] ?? tool.name}</span>
                                                        </span>
                                                    ))}
                                                </>
                                            )}
                                            {msg.activeTools?.map((toolName, idx) => (
                                                <span
                                                    key={`${msg.id}_active_${idx}`}
                                                    className="inline-flex items-center gap-1 text-[10px] font-medium px-2.5 py-0.5 rounded-full bg-[#f5f5f7] dark:bg-neutral-800 text-[#1d1d1f] dark:text-white border border-[#d2d2d7]/60 dark:border-neutral-700"
                                                >
                                                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                                    <span>Checking {TOOL_LABELS[toolName] ?? toolName}...</span>
                                                </span>
                                            ))}

                                            {typeof msg.latencyMs === "number" && (
                                                <span className="inline-flex items-center gap-1 text-[10px] text-[#86868b] ml-1">
                                                    <Clock className="w-2.5 h-2.5" />
                                                    <span>{(msg.latencyMs / 1000).toFixed(1)}s</span>
                                                </span>
                                            )}
                                        </div>
                                    )}
                                </div>
                            ))}

                            <div ref={bottomRef} />
                        </>
                    )}
                </div>

                {/* Input Composer */}
                <div className="border-t border-[#f5f5f7] dark:border-neutral-800/80 p-3 sm:p-4 bg-[#fbfbfd]/60 dark:bg-[#121215]">
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            void sendMessage(input);
                        }}
                        className="flex items-end gap-2"
                    >
                        <Textarea
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            onKeyDown={handleKeyDown}
                            disabled={isLoading}
                            rows={1}
                            placeholder="Ask about your scores, weak topics, or progress over time... (Enter to send)"
                            className="min-h-[42px] max-h-[120px] resize-none rounded-2xl bg-white dark:bg-neutral-900 border-[#d2d2d7] dark:border-neutral-700 text-xs sm:text-sm py-2.5 px-4 focus-visible:ring-1 focus-visible:ring-[#1d1d1f] dark:focus-visible:ring-white"
                        />

                        {isLoading ? (
                            <Button
                                type="button"
                                onClick={handleStopStreaming}
                                className="rounded-full h-[42px] px-4 bg-red-600 hover:bg-red-700 text-white shadow-none shrink-0 flex items-center gap-1.5"
                            >
                                <Square className="w-3 h-3 fill-current" />
                                <span className="hidden sm:inline text-xs font-medium">Stop</span>
                            </Button>
                        ) : (
                            <Button
                                type="submit"
                                disabled={input.trim().length < 2}
                                className="rounded-full h-[42px] px-4 bg-[#1d1d1f] hover:bg-black dark:bg-white dark:hover:bg-[#f5f5f7] text-white dark:text-[#1d1d1f] shadow-none shrink-0 flex items-center gap-1.5"
                            >
                                <Send className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline text-xs font-medium">Ask</span>
                            </Button>
                        )}
                    </form>
                </div>
            </div>
        </div>
    );
};

export default PerformanceAnalyst;