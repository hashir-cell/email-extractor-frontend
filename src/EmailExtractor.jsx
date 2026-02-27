import React, { useEffect, useMemo, useRef, useState } from "react";

const PORTAL_TOP_OFFSET = "clamp(72px, 8vh, 110px)";
const API_URL = (import.meta?.env?.VITE_FIN_ANALYST_API_URL) || "https://email-extractor.hashir-b1b.workers.dev";


let SESSION_ID = null;

const getHeaders = () => {
  const current = localStorage.getItem("session_id");
  if (current && current !== SESSION_ID) SESSION_ID = current;
  if (!SESSION_ID) throw new Error("No session");
  return { "X-Session-ID": SESSION_ID };
};

const validateSession = async (sessionId) => {
  try {
    const res = await fetch(`${API_URL}/accounts`, {
      headers: { "X-Session-ID": sessionId },
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Array.isArray(data.accounts);
  } catch {
    return false;
  }
};

const ensureSession = async () => {
  const current = localStorage.getItem("session_id");

  if (current) {
    const isValid = await validateSession(current);
    if (isValid) {
      SESSION_ID = current;
      return current;
    }
    clearSession();
  }

  const res = await fetch(`${API_URL}/session`, { method: "POST" });
  if (!res.ok) throw new Error("Failed to create session");
  const data = await res.json();

  SESSION_ID = data.session_id;
  localStorage.setItem("session_id", SESSION_ID);
  return SESSION_ID;
};

const loginProvider = async () => {
  await ensureSession();
  const res = await fetch(`${API_URL}/login/gmail`, { headers: getHeaders() });
  if (!res.ok) throw new Error("Login failed");
  const { auth_url } = await res.json();
  return auth_url;
};

const getAccounts = async () => {
  await ensureSession();
  const res = await fetch(`${API_URL}/accounts`, { headers: getHeaders() });
  if (!res.ok) return [];
  const data = await res.json();
  return data.accounts || [];
};

const disconnectAccount = async (account) => {
  await ensureSession();

  const res = await fetch(`${API_URL}/accounts?account=${encodeURIComponent(account)}`, {
    method: "DELETE",
    headers: getHeaders(),
  });

  if (!res.ok) {
    const errorText = await res.text().catch(() => "Unknown error");
    console.error("Disconnect failed:", res.status, errorText);
    throw new Error(`Failed to disconnect account: ${res.status}`);
  }

  const remainingAccounts = await getAccounts();
  if (remainingAccounts.length === 0) clearSession();
  return remainingAccounts;
};

export const processCsv = async (files, accounts) => {
  await ensureSession();

  const form = new FormData();
  files.forEach((file) => form.append("files", file));
  accounts.forEach((acc) => form.append("accounts", acc));

  const res = await fetch(`${API_URL}/process`, {
    method: "POST",
    headers: getHeaders(),
    body: form,
  });

  if (!res.ok) {
    const text = await res.text();
    let errorMessage = text || "Failed to start processing";
    
    try {
      const errorData = JSON.parse(text);
      if (errorData.detail) {
        errorMessage = errorData.detail;
      }
    } catch {
      // If not JSON, use the text as is
    }
    
    throw new Error(errorMessage);
  }

  return res.json();
};

export const getProcessStatus = async () => {
  await ensureSession();
  
  const res = await fetch(`${API_URL}/process/status`, {
    headers: getHeaders(),
  });

  if (!res.ok) {
    const text = await res.text();
    let errorMessage = "Failed to get status";
    
    try {
      const errorData = JSON.parse(text);
      if (errorData.detail) {
        errorMessage = errorData.detail;
      }
    } catch {
      // Use default message
    }
    
    throw new Error(errorMessage);
  }

  return res.json();
};

export const downloadCsv = async (type) => {
  await ensureSession();
  
  const res = await fetch(
    `${API_URL}/process/download/${type}`,  
    { headers: getHeaders() }
  );

  if (!res.ok) {
    throw new Error("Download failed");
  }

  return res.json();
};

export const clearSession = () => {
  localStorage.removeItem("session_id");
  SESSION_ID = null;
};

export const hasSession = () => {
  return !!localStorage.getItem("session_id");
};

// ─── CSV Preview Modal ────────────────────────────────────────────────────────

function parseCsv(csvText) {
  if (!csvText) return { headers: [], rows: [] };

  // Proper RFC-4180 char-by-char parser — handles newlines inside quoted fields
  const allRows = [];
  let row = [];
  let field = "";
  let inQuote = false;
  const text = csvText;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuote) {
      if (ch === '"' && next === '"') {
        field += '"'; i++;           // escaped "" → single "
      } else if (ch === '"') {
        inQuote = false;             // closing quote
      } else {
        field += ch;                 // any char incl. \n inside quotes
      }
    } else {
      if (ch === '"') {
        inQuote = true;
      } else if (ch === ',') {
        row.push(field); field = "";
      } else if (ch === '\r' && next === '\n') {
        row.push(field); field = "";
        if (row.some(Boolean)) allRows.push(row);
        row = []; i++;               // skip \n of \r\n
      } else if (ch === '\n' || ch === '\r') {
        row.push(field); field = "";
        if (row.some(Boolean)) allRows.push(row);
        row = [];
      } else {
        field += ch;
      }
    }
  }
  // flush last field
  row.push(field);
  if (row.some(Boolean)) allRows.push(row);

  if (allRows.length === 0) return { headers: [], rows: [] };

  const clean = (v) => String(v ?? "").replace(/^"+|"+$/g, "").replace(/[\r\n]+/g, " ").trim();
  const headers = allRows[0].map(clean);
  const rows    = allRows.slice(1).map((r) => r.map(clean));
  return { headers, rows };
}

function CsvTable({ csvText }) {
  const { headers, rows } = parseCsv(csvText);
  if (headers.length === 0) {
    return <p className="text-sm text-gray-500 text-center py-8">No data available.</p>;
  }
  return (
    <div style={{ overflowX: "auto", overflowY: "auto", maxHeight: "55vh" }}>
      <table className="text-sm" style={{ borderCollapse: "collapse", tableLayout: "auto", whiteSpace: "nowrap" }}>
        <thead className="sticky top-0 z-10 bg-gray-100">
          <tr>
            {headers.map((h, i) => (
              <th
                key={i}
                className="px-3 py-2 text-left font-semibold text-gray-700 border border-gray-200"
                style={{ whiteSpace: "nowrap" }}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, ri) => (
            <tr key={ri} className={ri % 2 === 0 ? "bg-white" : "bg-gray-50"}>
              {headers.map((_, ci) => (
                <td
                  key={ci}
                  className="px-3 py-1.5 border border-gray-200 text-gray-800"
                  style={{ whiteSpace: "nowrap" }}
                >
                  <CellValue value={row[ci] ?? ""} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CELL_LIMIT = 40;

function CellValue({ value }) {
  const [open, setOpen] = useState(false);
  const str = String(value ?? "").replace(/[\r\n]+/g, " ");

  if (str.length <= CELL_LIMIT) {
    return <span>{str}</span>;
  }

  return (
    <span style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 4 }}>
      <span>{str.slice(0, CELL_LIMIT)}</span>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{
          fontSize: 11,
          padding: "1px 5px",
          borderRadius: 4,
          border: "1px solid #d1d5db",
          background: open ? "#e0e7ff" : "#f3f4f6",
          color: open ? "#4338ca" : "#6b7280",
          cursor: "pointer",
          lineHeight: 1.4,
          flexShrink: 0,
        }}
        title="Show full value"
      >
        {open ? "▲" : "…"}
      </button>
      {open && (
        <span
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            zIndex: 100,
            background: "#fff",
            border: "1px solid #d1d5db",
            borderRadius: 6,
            boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
            padding: "8px 12px",
            minWidth: 220,
            maxWidth: 420,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            fontSize: 12,
            color: "#111827",
            lineHeight: 1.6,
          }}
        >
          {str}
          <button
            onClick={() => setOpen(false)}
            style={{
              display: "block",
              marginTop: 6,
              fontSize: 11,
              color: "#6b7280",
              background: "none",
              border: "none",
              cursor: "pointer",
              padding: 0,
            }}
          >
            close ▲
          </button>
        </span>
      )}
    </span>
  );
}
function CsvPreviewModal({ data, onClose, onDownload }) {
  const [activeTab, setActiveTab] = useState("digest");
  if (!data) return null;

  const tabs = [
    { key: "digest",     label: "📊 Expense Digest",          color: "green",  csv: data.digest_csv,     filename: data.digest_filename },
    { key: "exceptions", label: "⚠️ Unmatched Transactions",  color: "yellow", csv: data.exceptions_csv,  filename: data.exceptions_filename },
  ];
  const current = tabs.find((t) => t.key === activeTab);
  const { rows } = parseCsv(current.csv);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.55)" }}
    >
      <div className="bg-white rounded-xl shadow-2xl w-full mx-4 flex flex-col" style={{ maxWidth: 1000, maxHeight: "90vh" }}>
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <div>
            <h3 className="text-xl font-bold text-gray-900">📋 Preview Results</h3>
            <p className="text-sm text-gray-500 mt-0.5">Review your data before downloading</p>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-700 text-2xl leading-none"
            title="Close preview"
          >
            ✕
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-gray-200 px-6 pt-3">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`mr-4 pb-2.5 text-sm font-medium border-b-2 transition-colors ${
                activeTab === tab.key
                  ? tab.color === "green"
                    ? "border-green-600 text-green-700"
                    : "border-yellow-500 text-yellow-700"
                  : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Row count badge */}
        <div className="px-6 py-2 text-xs text-gray-400">
          {rows.length} row{rows.length !== 1 ? "s" : ""} · {current.filename}
        </div>

        {/* Table */}
        <div className="px-6 pb-4 flex-1 overflow-hidden">
          <CsvTable csvText={current.csv} />
        </div>

        {/* Footer actions */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-gray-200 bg-gray-50 rounded-b-xl">
          <button
            onClick={onClose}
            className="px-5 py-2 text-sm border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-100 transition-colors"
          >
            Close
          </button>
          <div className="flex gap-3">
            <button
              onClick={() => onDownload(data.digest_csv, data.digest_filename)}
              className="px-5 py-2 text-sm bg-green-600 hover:bg-green-700 text-white rounded-lg font-medium transition-colors"
            >
              ⬇ Download Digest
            </button>
            <button
              onClick={() => onDownload(data.exceptions_csv, data.exceptions_filename)}
              className="px-5 py-2 text-sm bg-yellow-500 hover:bg-yellow-600 text-white rounded-lg font-medium transition-colors"
            >
              ⬇ Download Exceptions
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function LoginButton({ onSuccess }) {
  const handleLogin = async () => {
    try {
      const authUrl = await loginProvider();

      const popup = window.open(
        "",
        "gmail-login",
        "width=500,height=650,scrollbars=yes,resizable=yes"
      );

      if (!popup) {
        alert("Please allow popups for this site");
        return;
      }

      const loadingHtml = `
        <!DOCTYPE html>
        <html>
          <head><title>Connecting to Gmail...</title></head>
          <body style="margin:0;font-family:system-ui;background:#f8f9fa;">
            <div style="text-align:center;padding:80px 20px;">
              <h2>Connecting to Gmail</h2>
              <p>Please wait while we redirect you to Google...</p>
              <div style="margin:40px auto;width:40px;height:40px;border:5px solid #eee;border-top:5px solid #dc3545;border-radius:50%;animation:s 1s linear infinite"></div>
            </div>
            <style>@keyframes s{to{transform:rotate(360deg)}}</style>
          </body>
        </html>
      `;

      popup.location.href = "data:text/html;base64," + btoa(loadingHtml);
      setTimeout(() => {
        popup.location.href = authUrl;
      }, 100);

      const messageHandler = (e) => {
        const data = e.data;
        if (data?.email && data?.provider === "gmail") {
          window.removeEventListener("message", messageHandler);
          popup.close();
          onSuccess();
        }
      };

      window.addEventListener("message", messageHandler);

      const checkClosed = setInterval(() => {
        if (popup.closed) {
          clearInterval(checkClosed);
          window.removeEventListener("message", messageHandler);
        }
      }, 500);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      alert("Login failed: " + message);
      console.error(err);
    }
  };

  return (
    <button
      onClick={handleLogin}
      className="px-8 py-3 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg shadow-sm transition-colors duration-200"
    >
      Login with Gmail
    </button>
  );
}

function AccountList({ selected, onChange, onAccountsChange }) {
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadAccounts = async (isRefresh = false) => {
    try {
      isRefresh ? setRefreshing(true) : setLoading(true);

      const list = await getAccounts();
      setAccounts(list);

      if (onAccountsChange) onAccountsChange(list);

      const validSelected = selected.filter((acc) => list.includes(acc));
      if (validSelected.length !== selected.length) onChange(validSelected);
    } catch (err) {
      console.error("Failed to load accounts:", err);
      setAccounts([]);
      if (onAccountsChange) onAccountsChange([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadAccounts();
  }, []);

  const toggle = (acc) => {
    const newSelected = selected.includes(acc)
      ? selected.filter((a) => a !== acc)
      : [...selected, acc];
    onChange(newSelected);
  };

  const handleDisconnect = async (acc) => {
    if (!confirm(`Disconnect ${acc}?`)) return;

    try {
      const remainingAccounts = await disconnectAccount(acc);
      setAccounts(remainingAccounts);
      onChange(selected.filter((a) => a !== acc));
      if (onAccountsChange) onAccountsChange(remainingAccounts);
    } catch (err) {
      alert("Failed to disconnect account");
      console.error(err);
    }
  };

  return (
    <div className="bg-white rounded-lg border border-gray-200 shadow-sm">
      <div className="p-6">
        <div className="flex justify-between items-center mb-4">
          <h5 className="text-lg font-semibold text-gray-900">Connected Gmail Accounts</h5>
          <button
            className="px-3 py-1.5 text-sm text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            onClick={() => loadAccounts(true)}
            disabled={loading || refreshing}
          >
            {refreshing ? (
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-3 h-3 border-2 border-gray-400 border-t-transparent rounded-full animate-spin" />
                Refreshing...
              </span>
            ) : (
              "Refresh"
            )}
          </button>
        </div>

        {loading ? (
          <p className="text-gray-500 text-sm">Loading accounts...</p>
        ) : accounts.length === 0 ? (
          <p className="text-gray-500 text-sm">
            No Gmail accounts connected yet. Click "Login with Gmail" to add one.
          </p>
        ) : (
          <div className="space-y-3">
            {accounts.map((acc) => (
              <div
                key={acc}
                className="flex items-center justify-between py-2"
              >
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    id={`chk-${acc}`}
                    checked={selected.includes(acc)}
                    onChange={() => toggle(acc)}
                    className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 focus:ring-2 cursor-pointer"
                  />
                  <label htmlFor={`chk-${acc}`} className="font-medium text-gray-900 cursor-pointer">
                    {acc}
                  </label>
                </div>
                <button
                  className="px-3 py-1.5 text-sm text-red-600 border border-red-300 rounded-md hover:bg-red-50 transition-colors"
                  onClick={() => handleDisconnect(acc)}
                >
                  Disconnect
                </button>
              </div>
            ))}
          </div>
        )}

        {accounts.length > 0 && (
          <p className="text-sm text-gray-500 mt-4">
            {selected.length} of {accounts.length} selected
          </p>
        )}
      </div>
    </div>
  );
}

export const CsvUpload = ({ selectedAccounts }) => {
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [polling, setPolling] = useState(false);
  const [progress, setProgress] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [showPreview, setShowPreview] = useState(false);
  const [previewData, setPreviewData] = useState(null);
  const uploadingRef = useRef(false);

  const decodeBase64 = (data) => {
    if (!data) return "";
    const sanitized = data.replace(/\s/g, "");
    try {
      return atob(sanitized);
    } catch (e) {
      console.error("Base64 decode error:", e);
      return "";
    }
  };

  const removeFile = (indexToRemove) => {
    setFiles((prevFiles) => prevFiles.filter((_, index) => index !== indexToRemove));
    setError(null); // Clear any errors when removing files
  };

  const handleUpload = async () => {
    if (files.length === 0) {
      setError("Please select at least one CSV file");
      return;
    }
    if (selectedAccounts.length === 0) {
      setError("Please select at least one Gmail account");
      return;
    }

    if (uploadingRef.current) {
      console.log("Upload already in progress, ignoring click");
      return;
    }

    uploadingRef.current = true;
    setUploading(true);
    setProgress("Uploading CSVs...");
    setResult(null);
    setError(null);

    try {
      setProgress("Scanning your Gmail accounts for receipts...");
      
      const response = await processCsv(files, selectedAccounts);
      console.log("Upload response:", response);
      
      setProgress("Processing transactions. Please wait...");
      setPolling(true);
    } catch (err) {
      console.error("Upload error:", err);
      const errorMessage = err.message || "Processing failed. Please try again.";
      setError(errorMessage);
      setUploading(false);
      uploadingRef.current = false;
      setResult(null);
      setProgress("");
    }
  };

  useEffect(() => {
  if (!polling) return;

  // Poll forever (no maxPolls)
  const interval = setInterval(async () => {
    try {
      const statusData = await getProcessStatus();
      const { status } = statusData;
      const statusError = statusData.error || statusData.detail || statusData.message;
      console.log("Current status:", status);


      if (status === "paused") {
        setProgress("Gmail rate limit exceeded. Please wait — processing will resume automatically...");
        return;
      }

      // Optional: if it returns to processing after pause, restore message
      if (status === "processing") {
        setProgress("Processing transactions. Please wait...");
      }

      if (status === "completed") {
        clearInterval(interval);

        console.log("Downloading results...");
        const digest = await downloadCsv("digest");
        const exceptions = await downloadCsv("exceptions");

        const resultData = {
          digest_csv: decodeBase64(digest.content),
          digest_filename: digest.filename || "ExpenseDigest.csv",
          exceptions_csv: decodeBase64(exceptions.content),
          exceptions_filename: exceptions.filename || "UnmatchedTransactions.csv",
        };

        setResult(resultData);
        setPreviewData(resultData);
        setShowPreview(true);

        setProgress("");
        setUploading(false);
        setPolling(false);
        uploadingRef.current = false;
      } else if (status === "failed") {
        clearInterval(interval);
        const errorMsg = statusError || "Processing failed. Please try again.";
        setError(errorMsg);
        setUploading(false);
        setPolling(false);
        uploadingRef.current = false;
        setProgress("");
      }
    } catch (err) {
      // ✅ NEW: do NOT stop polling forever; just show a transient warning and keep polling
      console.error("Polling error:", err);
      setProgress("Still working... (temporary network issue while checking status)");
      // keep polling
    }
  }, 3000);

  return () => {
    console.log("Cleaning up polling interval");
    clearInterval(interval);
  };
}, [polling]);


  const downloadFile = (content, filename) => {
    if (!content) {
      setError("File is empty or failed to decode");
      return;
    }
    
    try {
      const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error("Download error:", error);
      setError("Failed to download file. Please try again.");
    }
  };

  const handleProcessAnother = () => {
    setResult(null);
    setProgress("");
    setFiles([]);
    setError(null);
    const input = document.getElementById("csv-input");
    if (input) input.value = "";
  };

  const canUpload = files.length > 0 && selectedAccounts.length > 0 && !uploading;

  return (
    <>
    {showPreview && previewData && (
      <CsvPreviewModal
        data={previewData}
        onClose={() => setShowPreview(false)}
        onDownload={downloadFile}
      />
    )}
    <div className="bg-white rounded-lg border border-gray-200 shadow-sm">
      <div className="p-6">
        <h5 className="text-lg font-semibold text-gray-900 mb-4">Upload Bank Statements CSV</h5>

        {!result && (
          <>
            <p className="text-sm text-gray-500 mb-3">
              You can select multiple CSV files
            </p>
            <input
              id="csv-input"
              type="file"
              accept=".csv,text/csv"
              multiple
              className="block w-full text-sm text-gray-900 border border-gray-300 rounded-lg cursor-pointer bg-gray-50 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500 p-2.5 mb-3 disabled:opacity-50 disabled:cursor-not-allowed"
              onChange={(e) => {
                const newFiles = Array.from(e.target.files || []);
                setFiles((prevFiles) => {
                  const allFiles = [...prevFiles, ...newFiles];
                  const uniqueFiles = allFiles.filter((file, index, self) =>
                    index === self.findIndex((f) => f.name === file.name && f.size === file.size)
                  );
                  return uniqueFiles;
                });
                setError(null); // Clear errors when new files are selected
              }}
              disabled={uploading}
            />
            
            {files.length > 0 && (
              <div className="mb-4 space-y-2">
                <p className="text-sm font-medium text-gray-700">Selected files:</p>
                {files.map((file, index) => (
                  <div
                    key={`${file.name}-${index}`}
                    className="flex items-center justify-between p-2 bg-green-50 border border-green-200 rounded-lg"
                  >
                    <span className="text-sm text-green-700 truncate flex-1">
                      📄 {file.name}
                    </span>
                    <button
                      onClick={() => removeFile(index)}
                      disabled={uploading}
                      className="ml-2 p-1 text-red-600 hover:text-red-800 hover:bg-red-100 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      title="Remove file"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {error && (
              <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg">
                <div className="flex items-start gap-3">
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 text-red-600 flex-shrink-0 mt-0.5" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                  </svg>
                  <div className="flex-1">
                    <h6 className="font-semibold text-red-800 mb-1">Error</h6>
                    <p className="text-sm text-red-700 whitespace-pre-wrap">{error}</p>
                  </div>
                  <button
                    onClick={() => setError(null)}
                    className="text-red-600 hover:text-red-800"
                    title="Dismiss"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                      <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                    </svg>
                  </button>
                </div>
              </div>
            )}

            <button
              className={`w-full py-3 rounded-lg font-medium transition-colors ${
                canUpload 
                  ? "bg-green-600 hover:bg-green-700 text-white" 
                  : "bg-gray-300 text-gray-500 cursor-not-allowed"
              }`}
              onClick={handleUpload}
              disabled={!canUpload}
            >
              {uploading ? (
                <span className="flex items-center justify-center gap-2">
                  <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Processing...
                </span>
              ) : (
                "Process Transactions"
              )}
            </button>

            {progress && (
              <div className="mt-4 p-3 bg-blue-50 border border-blue-200 rounded-lg text-center text-sm text-blue-800">
                {progress}
              </div>
            )}
          </>
        )}

        {result && (
          <div className="text-center">
            <h5 className="text-xl text-green-600 font-semibold mb-6 flex items-center justify-center gap-2">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="currentColor" viewBox="0 0 16 16">
                <path d="M16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0m-3.97-3.03a.75.75 0 0 0-1.08.022L7.477 9.417 5.384 7.323a.75.75 0 0 0-1.06 1.06L6.97 11.03a.75.75 0 0 0 1.079-.02l3.992-4.99a.75.75 0 0 0-.01-1.05z"/>
              </svg>
              Processing Complete!
            </h5>

            <div className="space-y-3">
              <button
                onClick={() => { setPreviewData(result); setShowPreview(true); }}
                className="w-full p-4 border-2 border-blue-300 rounded-lg hover:bg-blue-50 transition-colors text-left"
              >
                <div className="font-semibold text-blue-700">👁 Preview & Download Results</div>
                <div className="text-sm text-gray-600 mt-1">Review Digest and Exceptions tables before downloading</div>
              </button>

              <div className="flex gap-3">
                <button
                  onClick={() => downloadFile(result.digest_csv, result.digest_filename)}
                  className="flex-1 p-3 border-2 border-green-300 rounded-lg hover:bg-green-50 transition-colors text-left"
                >
                  <div className="font-semibold text-green-700 text-sm">📊 Expense Digest</div>
                  <div className="text-xs text-gray-500 mt-0.5">Direct download</div>
                </button>
                <button
                  onClick={() => downloadFile(result.exceptions_csv, result.exceptions_filename)}
                  className="flex-1 p-3 border-2 border-yellow-300 rounded-lg hover:bg-yellow-50 transition-colors text-left"
                >
                  <div className="font-semibold text-yellow-700 text-sm">⚠️ Exceptions</div>
                  <div className="text-xs text-gray-500 mt-0.5">Direct download</div>
                </button>
              </div>
            </div>

            <button
              onClick={handleProcessAnother}
              className="mt-6 px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium transition-colors"
            >
              Process Another File
            </button>
            
            <p className="text-sm text-gray-500 mt-4">
              Your Gmail accounts remain connected
            </p>
          </div>
        )}

        {!result && (
          <div className="mt-4 text-center text-sm text-gray-500">
            <strong>Selected Accounts:</strong>{" "}
            {selectedAccounts.length > 0 ? selectedAccounts.join(", ") : "None selected"}
          </div>
        )}
      </div>
    </div>
    </>
  );
};

export default function GmailReceiptMatcherTool() {
  const [selectedAccounts, setSelectedAccounts] = useState([]);
  const [connectedAccounts, setConnectedAccounts] = useState([]);
  const [refreshKey, setRefreshKey] = useState(0);

  const handleLoginSuccess = () => {
    setRefreshKey((k) => k + 1);
  };

  const handleAccountsChange = (accounts) => {
    setConnectedAccounts(accounts);
    setSelectedAccounts((prev) => prev.filter((acc) => accounts.includes(acc)));
  };

  const footerText = useMemo(() => {
    return selectedAccounts.length > 0
      ? `Ready to scan ${selectedAccounts.length} Gmail account(s)`
      : "Connect a Gmail account to get started";
  }, [selectedAccounts.length]);

  return (
    <div style={{ paddingTop: PORTAL_TOP_OFFSET }} className="w-full max-w-full overflow-x-hidden">
      <div className="container mx-auto px-4 py-8 max-w-6xl">
        <div className="text-center mb-8">
          <h1 className="text-4xl md:text-5xl font-bold text-blue-600 mb-3">Email Extractor</h1>
          <p className="text-lg text-gray-600">
            Automatically match bank transactions with receipts from your Gmail
          </p>
        </div>

        <div className="flex justify-center mb-8">
          <div className="text-center">
            <LoginButton onSuccess={handleLoginSuccess} />
            <p className="text-sm text-gray-500 mt-3">Click to connect your Gmail account</p>
          </div>
        </div>

        <div className="max-w-3xl mx-auto mb-6">
          <div key={refreshKey}>
            <AccountList
              selected={selectedAccounts}
              onChange={setSelectedAccounts}
              onAccountsChange={handleAccountsChange}
            />
          </div>
        </div>

        {selectedAccounts.length > 0 && (
          <div className="max-w-3xl mx-auto mb-8">
            <CsvUpload selectedAccounts={selectedAccounts} />
          </div>
        )}

        <div className="max-w-3xl mx-auto">
          <div className="bg-white rounded-lg border border-gray-200 shadow-sm">
            <div className="p-6">
              <h5 className="text-lg font-semibold text-gray-900 text-center mb-6">How It Works</h5>
              <div className="grid md:grid-cols-3 gap-6">
                <div className="text-center">
                  <div className="w-12 h-12 bg-blue-600 text-white rounded-full flex items-center justify-center mx-auto mb-3">
                    <span className="text-xl font-bold">1</span>
                  </div>
                  <h6 className="font-semibold text-gray-900 mb-2">Connect Gmail</h6>
                  <p className="text-sm text-gray-600">
                    Login and select the accounts containing your receipts
                  </p>
                </div>

                <div className="text-center">
                  <div className="w-12 h-12 bg-blue-600 text-white rounded-full flex items-center justify-center mx-auto mb-3">
                    <span className="text-xl font-bold">2</span>
                  </div>
                  <h6 className="font-semibold text-gray-900 mb-2">Upload CSV</h6>
                  <p className="text-sm text-gray-600">
                    Upload your bank statement in CSV format
                  </p>
                </div>

                <div className="text-center">
                  <div className="w-12 h-12 bg-blue-600 text-white rounded-full flex items-center justify-center mx-auto mb-3">
                    <span className="text-xl font-bold">3</span>
                  </div>
                  <h6 className="font-semibold text-gray-900 mb-2">Download Results</h6>
                  <p className="text-sm text-gray-600">
                    Get matched transactions and exceptions reports
                  </p>
                </div>
              </div>

              <div className="text-center mt-6 text-sm text-gray-500">
                Connected: <strong>{connectedAccounts.length}</strong> · Selected:{" "}
                <strong>{selectedAccounts.length}</strong>
              </div>
            </div>
          </div>
        </div>

        <div className="text-center mt-8 text-sm text-gray-500">
          <p>{footerText}</p>
        </div>
      </div>
    </div>
  );
}