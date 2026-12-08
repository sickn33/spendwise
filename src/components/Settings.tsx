import { useCallback, useEffect, useRef, useState, memo } from 'react';
import { exportToExcel, exportToCSV, importCardExcel, previewCardExcel, type ImportPreviewResult } from '../services/importer';
import { db, getTransactions, clearAllTransactions } from '../db/database';
import { invalidateClassifierCache } from '../services/classifier';
import { invalidateQueryCache } from '../services/queryCache';
import type { Transaction } from '../types';
import { ImportPreviewModal } from './ImportPreviewModal';
import { ConfirmDialog } from './ConfirmDialog';
import { createBackupSnapshot, parseBackupText, restoreBackup, type BackupSnapshotV2 } from '../services/backup';
import {
    loadGmailSyncSettings,
    saveGmailSyncSettings,
    loadGmailToken,
    saveGmailToken,
    clearGmailToken,
    isGmailTokenValid,
    requestGmailAccessToken,
    syncCardTransactionsFromGmail,
    cleanupLikelyGmailDuplicates,
    type GmailAccessToken,
    type GmailSyncSettings
} from '../services/gmailSync';
import { useLocalBackup } from '../hooks/useLocalBackup';
import {
    Upload,
    Download,
    FileJson,
    FileSpreadsheet,
    Trash2,
    Shield,
    Database,
    AlertTriangle,
    Mail,
    RefreshCcw,
    Link2Off,
    HardDrive
} from 'lucide-react';

const LAST_GMAIL_SYNC_KEY = 'spendwise-gmail-last-sync';

type ActionResult = { success: boolean; message: string };

function ActionFeedback({ label, result, pending }: { label: string; result: ActionResult | null; pending?: string }) {
    return (
        <div
            role="status"
            aria-label={label}
            className={result && !pending ? `mt-md p-md font-mono text-xs border-l-4 ${result.success ? 'border-success text-success' : 'border-danger text-danger'}` : undefined}
        >
            {pending ?? result?.message}
        </div>
    );
}

interface SettingsProps {
    onTransactionsImported?: () => void;
    onBackupRestored?: (snapshot: BackupSnapshotV2) => void;
    backupController?: ReturnType<typeof useLocalBackup>;
}

export const Settings = memo(function Settings({ onTransactionsImported, onBackupRestored, backupController }: SettingsProps) {
    const [importing, setImporting] = useState(false);
    const [importResult, setImportResult] = useState<ActionResult | null>(null);
    const [exporting, setExporting] = useState(false);
    const [exportResult, setExportResult] = useState<ActionResult | null>(null);
    const [restoreResult, setRestoreResult] = useState<ActionResult | null>(null);
    const [backupResult, setBackupResult] = useState<ActionResult | null>(null);
    const [clearResult, setClearResult] = useState<ActionResult | null>(null);
    const [showClearConfirm, setShowClearConfirm] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [dragOver, setDragOver] = useState(false);
    const [pendingImport, setPendingImport] = useState<{
        file: File;
        preview: ImportPreviewResult;
        existingTransactions: ReadonlyMap<number, Transaction>;
    } | null>(null);
    const [gmailSettings, setGmailSettings] = useState<GmailSyncSettings>(() => loadGmailSyncSettings());
    const [gmailToken, setGmailToken] = useState<GmailAccessToken | null>(() => loadGmailToken());
    const [gmailSyncing, setGmailSyncing] = useState(false);
    const [gmailCleaning, setGmailCleaning] = useState(false);
    const [gmailResult, setGmailResult] = useState<ActionResult | null>(null);
    const [gmailCleanupConfirm, setGmailCleanupConfirm] = useState(false);
    const [pendingRestore, setPendingRestore] = useState<BackupSnapshotV2 | null>(null);
    const [restoring, setRestoring] = useState(false);
    const ownBackupController = useLocalBackup();
    const { 
        fileHandle, 
        permissionStatus, 
        connectBackup, 
        disconnectBackup, 
        requestPermission,
        error: backupError
    } = backupController ?? ownBackupController;

    const fileInputRef = useRef<HTMLInputElement>(null);
    const restoreInputRef = useRef<HTMLInputElement>(null);

    async function handleFileSelect(file: File) {
        if (!/\.(xlsx|csv)$/i.test(file.name)) {
            setImportResult({ success: false, message: 'Please select an Excel (.xlsx) or CSV (.csv) file.' });
            return;
        }

        setImporting(true);
        setImportResult(null);

        try {
            // Use preview instead of direct import
            const previewResult = await previewCardExcel(file);
            
            if (previewResult.success) {
                const ids = previewResult.items.flatMap(item =>
                    item.status === 'modified' && item.existingId !== undefined ? [item.existingId] : []
                );
                const existing = ids.length ? await db.transactions.bulkGet(ids) : [];
                const existingTransactions = new Map<number, Transaction>();
                for (const transaction of existing) {
                    if (transaction?.id !== undefined) existingTransactions.set(transaction.id, transaction);
                }
                setPendingImport({ file, preview: previewResult, existingTransactions });
            } else {
                setImportResult({
                    success: false,
                    message: `Error: ${previewResult.errors.join(', ')}`
                });
            }
        } catch (err) {
            setImportResult({
                success: false,
                message: `Error while parsing: ${err instanceof Error ? err.message : 'Unknown error'}`
            });
        } finally {
            setImporting(false);
        }
    }

    async function handleConfirmImport(updateExisting: boolean) {
        if (!pendingImport) return;
        
        setImporting(true);
        try {
            const result = await importCardExcel(pendingImport.file, updateExisting);
            
            if (result.success) {
                setImportResult({
                    success: true,
                    message: `Imported ${result.imported} transactions. ${result.skipped} duplicate(s) skipped.${updateExisting && result.updated > 0 ? ` ${result.updated} updated.` : ''}`
                });
                if (result.imported > 0 || result.updated > 0) {
                    onTransactionsImported?.();
                }
            } else {
                setImportResult({
                    success: false,
                    message: `Error: ${result.errors.join(', ')}`
                });
            }
        } catch (err) {
            setImportResult({
                success: false,
                message: `Error during import: ${err instanceof Error ? err.message : 'Unknown error'}`
            });
        } finally {
            setImporting(false);
            setPendingImport(null);
        }
    }

    async function handleExportExcel() {
        setExportResult(null);
        setExporting(true);
        try {
            const transactions = await getTransactions();
            await exportToExcel(transactions, `spendwise_export_${new Date().toISOString().split('T')[0]}.xlsx`);
            setExportResult({ success: true, message: 'Excel export downloaded.' });
        } catch (error) {
            setExportResult({ success: false, message: error instanceof Error ? error.message : 'Export failed.' });
        } finally {
            setExporting(false);
        }
    }

    async function handleExportCSV() {
        setExportResult(null);
        setExporting(true);
        try {
            const transactions = await getTransactions();
            exportToCSV(transactions, `spendwise_export_${new Date().toISOString().split('T')[0]}.csv`);
            setExportResult({ success: true, message: 'CSV export downloaded.' });
        } catch (error) {
            setExportResult({ success: false, message: error instanceof Error ? error.message : 'Export failed.' });
        } finally {
            setExporting(false);
        }
    }

    async function handleExportJSON() {
        setExportResult(null);
        setExporting(true);
        try {
            const exportData = await createBackupSnapshot();

            const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `spendwise_backup_${new Date().toISOString().split('T')[0]}.json`;
            a.click();
            URL.revokeObjectURL(url);
            setExportResult({ success: true, message: 'JSON backup downloaded.' });
        } catch (error) {
            setExportResult({ success: false, message: error instanceof Error ? error.message : 'Export failed.' });
        } finally {
            setExporting(false);
        }
    }

    async function handleRestoreFile(file: File) {
        setRestoreResult(null);
        if (!file.name.toLowerCase().endsWith('.json')) {
            setRestoreResult({ success: false, message: 'Please select a SpendWise JSON backup.' });
            if (restoreInputRef.current) restoreInputRef.current.value = '';
            return;
        }
        try {
            setPendingRestore(parseBackupText(await file.text()));
        } catch (error) {
            setRestoreResult({ success: false, message: error instanceof Error ? error.message : 'Invalid backup file.' });
        } finally {
            if (restoreInputRef.current) restoreInputRef.current.value = '';
        }
    }

    async function handleConfirmRestore() {
        if (!pendingRestore) return;
        setRestoring(true);
        try {
            await restoreBackup(pendingRestore);
            invalidateClassifierCache();
            invalidateQueryCache();
            setRestoreResult({
                success: true,
                message: `Backup restored: ${pendingRestore.transactions.length} transactions, ${pendingRestore.categories.length} categories, ${pendingRestore.budgets.length} budgets, ${pendingRestore.savingsGoals.length} goals.`,
            });
            setPendingRestore(null);
            if (onBackupRestored) onBackupRestored(pendingRestore);
            else onTransactionsImported?.();
        } catch (error) {
            setRestoreResult({ success: false, message: error instanceof Error ? error.message : 'Restore failed without changing the ledger.' });
        } finally {
            setRestoring(false);
        }
    }

    async function handleClearData() {
        setClearResult(null);
        setClearing(true);
        try {
            await clearAllTransactions();
            invalidateClassifierCache();
            invalidateQueryCache();
            setShowClearConfirm(false);
            setClearResult({ success: true, message: 'All transactions have been removed.' });
            onTransactionsImported?.();
        } catch {
            setClearResult({ success: false, message: 'Error during deletion.' });
        } finally {
            setClearing(false);
        }
    }

    async function handleConnectBackup() {
        setBackupResult(null);
        try {
            const handle = await connectBackup();
            if (handle) setBackupResult({ success: true, message: 'Backup file connected.' });
        } catch (error) {
            setBackupResult({ success: false, message: error instanceof Error ? error.message : 'Could not connect the backup file.' });
        }
    }

    async function handleDisconnectBackup() {
        setBackupResult(null);
        try {
            await disconnectBackup();
            setBackupResult({ success: true, message: 'Backup file disconnected.' });
        } catch (error) {
            setBackupResult({ success: false, message: error instanceof Error ? error.message : 'Could not disconnect the backup file.' });
        }
    }

    async function handleBackupPermission() {
        setBackupResult(null);
        const granted = await requestPermission();
        setBackupResult({
            success: granted,
            message: granted ? 'Backup access restored.' : 'Backup access was not granted.'
        });
    }

    function handleDrop(e: React.DragEvent) {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files[0];
        if (file && !importing && !pendingImport) void handleFileSelect(file);
    }

    function updateGmailSettings(updates: Partial<GmailSyncSettings>) {
        const next = { ...gmailSettings, ...updates };
        setGmailSettings(next);
        saveGmailSyncSettings(next);
    }

    const runGmailSync = useCallback(async (silent: boolean = false) => {
        if (!gmailToken || !isGmailTokenValid(gmailToken)) {
            clearGmailToken();
            setGmailToken(null);
            if (!silent) {
                setGmailResult({ success: false, message: "Gmail session expired. Reconnect the account." });
            }
            return;
        }

        setGmailSyncing(true);
        try {
            const result = await syncCardTransactionsFromGmail({
                accessToken: gmailToken.accessToken,
                senderEmail: gmailSettings.senderEmail,
                searchQuery: gmailSettings.searchQuery,
                maxResults: gmailSettings.maxResults
            });

            if (result.imported + result.updated + result.removed > 0) {
                onTransactionsImported?.();
            }

            const syncedAt = new Date().toISOString();
            localStorage.setItem(LAST_GMAIL_SYNC_KEY, syncedAt);

            const message = result.errors.length > 0
                ? `Sync completed: ${result.imported} imported, ${result.updated} updated, ${result.removed} removed, ${result.skipped} skipped, ${result.errors.length} errors.`
                : `Sync completed: ${result.imported} imported, ${result.updated} updated, ${result.removed} removed, ${result.skipped} duplicates skipped.`;

            setGmailResult({ success: result.errors.length === 0, message });
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Error during Gmail sync';
            if (message.includes('authorization expired') || message.includes('revoked')) {
                clearGmailToken();
                setGmailToken(null);
            }
            setGmailResult({ success: false, message });
        } finally {
            setGmailSyncing(false);
        }
    }, [gmailSettings.maxResults, gmailSettings.searchQuery, gmailSettings.senderEmail, gmailToken, onTransactionsImported]);

    async function handleConnectGmail() {
        setGmailSyncing(true);
        try {
            const token = await requestGmailAccessToken(gmailSettings.googleClientId);
            setGmailToken(token);
            saveGmailToken(token);
            setGmailResult({ success: true, message: 'Gmail connected successfully.' });
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Gmail connection failed';
            setGmailResult({ success: false, message });
        } finally {
            setGmailSyncing(false);
        }
    }

    function handleDisconnectGmail() {
        clearGmailToken();
        setGmailToken(null);
        setGmailResult({ success: true, message: 'Gmail account disconnected.' });
    }

    async function handleCleanupGmailDuplicates() {
        setGmailCleanupConfirm(false);
        setGmailCleaning(true);
        try {
            const result = await cleanupLikelyGmailDuplicates();
            if (result.removed > 0) {
                onTransactionsImported?.();
            }
            setGmailResult({
                success: true,
                message: `Cleanup completed: ${result.removed} duplicate transaction${result.removed === 1 ? '' : 's'} removed from ${result.scanned} scanned.`
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Error during duplicate cleanup';
            setGmailResult({ success: false, message });
        } finally {
            setGmailCleaning(false);
        }
    }

    useEffect(() => {
        if (!gmailToken) return;
        if (isGmailTokenValid(gmailToken)) return;

        clearGmailToken();
        setGmailToken(null);
        setGmailResult({ success: false, message: "Gmail session expired. Reconnect the account." });
    }, [gmailToken]);

    useEffect(() => {
        if (!gmailSettings.autoSync) return;
        if (!gmailToken || !isGmailTokenValid(gmailToken)) return;

        const intervalMs = Math.max(1, gmailSettings.pollingMinutes) * 60_000;
        const intervalId = window.setInterval(() => {
            void runGmailSync(true);
        }, intervalMs);

        return () => window.clearInterval(intervalId);
    }, [gmailSettings.autoSync, gmailSettings.pollingMinutes, gmailToken, runGmailSync]);

    return (
        <div className="max-w-4xl mx-auto space-y-2xl">
            {/* Page Header - Industrial Style */}
            <div className="page-header border-b pb-xl mb-xl">
                <div>
                    <h1 className="font-display">SYSTEM SETTINGS</h1>
                    <div className="flex items-center gap-sm text-muted font-mono text-[10px] uppercase tracking-[0.2em] mt-2">
                        <span>CONTROL PANEL</span>
                        <div className="w-8 h-px bg-border-structural"></div>
                        <span>v1.1.0_STABLE</span>
                    </div>
                </div>
            </div>

            <div className="grid-2">
                {/* Left Column: Import & Gmail */}
                <div className="space-y-xl">
                    
                    {/* Import Section - Technical Spec Box */}
                    <div className="card">
                        <div className="card-header">
                            <h2 className="card-title">DATA IMPORT</h2>
                            <div className="text-[10px] font-mono text-muted">MODULE 01</div>
                        </div>
                        
                        <div 
                            className={`p-xl border-2 border-dashed border-border-structural bg-concrete/10 transition-all ${dragOver ? 'border-accent-signal bg-accent-signal/5' : ''}`}
                            onDrop={handleDrop}
                            onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                            onDragLeave={() => setDragOver(false)}
                        >
                            <label className="flex flex-col items-center justify-center gap-md cursor-pointer py-xl group focus-within:outline-2 focus-within:outline-ink">
                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    accept=".xlsx,.csv"
                                    className="sr-only"
                                    aria-label="Import Excel or CSV file"
                                    disabled={importing}
                                    onChange={event => {
                                        const file = event.target.files?.[0];
                                        event.target.value = '';
                                        if (file) void handleFileSelect(file);
                                    }}
                                />
                                <div className="w-12 h-12 flex items-center justify-center bg-concrete group-hover:bg-accent-signal group-hover:text-white transition-all">
                                    <Upload size={20} />
                                </div>
                                <div className="text-center">
                                    <p className="font-mono text-xs font-bold uppercase tracking-wider">IMPORT EXCEL OR CSV</p>
                                    <p className="text-xs text-muted">.xlsx and .csv, including SpendWise exports</p>
                                    <p className="font-mono text-[9px] text-muted mt-2 uppercase tracking-[0.1em]">
                                        {importing ? 'STATUS: PROCESSING...' : 'STATUS: READY_FOR_INPUT'}
                                    </p>
                                </div>
                            </label>
                            <ActionFeedback label="Import feedback" result={importResult} pending={importing ? 'Processing import…' : undefined} />
                        </div>
                    </div>

                    {/* Gmail Sync - Industrial Specs */}
                    <div className="card">
                        <div className="card-header">
                            <h2 className="card-title">GMAIL SYNCHRONIZER</h2>
                            <div className={`px-2 py-0.5 font-mono text-[9px] uppercase border ${gmailToken && isGmailTokenValid(gmailToken) ? 'border-success text-success bg-success/5' : 'border-border-structural text-muted'}`}>
                                {gmailToken && isGmailTokenValid(gmailToken) ? 'STATUS: ONLINE' : 'STATUS: OFFLINE'}
                            </div>
                        </div>

                        <div className="space-y-lg">
                            <div className="grid gap-md">
                                <div className="input-group">
                                    <label htmlFor="gmail-client-id" className="input-label">GOOGLE CLIENT ID</label>
                                    <input
                                        id="gmail-client-id"
                                        type="text"
                                        className="input font-mono text-xs"
                                        placeholder="CLIENT_ID.apps.googleusercontent.com"
                                        value={gmailSettings.googleClientId}
                                        onChange={e => updateGmailSettings({ googleClientId: e.target.value })}
                                    />
                                </div>
                                
                                <div className="input-group">
                                    <label htmlFor="gmail-sender-email" className="input-label">BANK SENDER EMAIL</label>
                                    <input
                                        id="gmail-sender-email"
                                        type="email"
                                        className="input font-mono text-xs"
                                        value={gmailSettings.senderEmail}
                                        onChange={e => updateGmailSettings({ senderEmail: e.target.value })}
                                    />
                                </div>

                                <div className="input-group">
                                    <label htmlFor="gmail-search-query" className="input-label">PERSONAL MAIL QUERY</label>
                                    <input
                                        id="gmail-search-query"
                                        type="text"
                                        className="input font-mono text-xs"
                                        placeholder="from:alerts@example.com OR subject:card-payment"
                                        value={gmailSettings.searchQuery}
                                        onChange={e => updateGmailSettings({ searchQuery: e.target.value })}
                                    />
                                </div>

                                <div className="grid grid-cols-2 gap-md">
                                    <div className="input-group">
                                        <label htmlFor="gmail-max-results" className="input-label">MAX RECORDS</label>
                                        <input
                                            id="gmail-max-results"
                                            type="number"
                                            className="input font-mono text-xs"
                                            value={gmailSettings.maxResults}
                                            onChange={e => updateGmailSettings({ maxResults: Number.parseInt(e.target.value || '25', 10) })}
                                        />
                                    </div>
                                    <div className="input-group">
                                        <label htmlFor="gmail-polling" className="input-label">POLLING INTERVAL (M)</label>
                                        <input
                                            id="gmail-polling"
                                            type="number"
                                            className="input font-mono text-xs"
                                            value={gmailSettings.pollingMinutes}
                                            onChange={e => updateGmailSettings({ pollingMinutes: Number.parseInt(e.target.value || '10', 10) })}
                                        />
                                    </div>
                                </div>
                            </div>
                            
                            <label className="flex items-center gap-md cursor-pointer group py-sm border-t border-b border-border-structural/30">
                                <div className={`w-4 h-4 border border-text-ink flex items-center justify-center transition-all ${gmailSettings.autoSync ? 'bg-text-ink' : 'bg-transparent'}`}>
                                    {gmailSettings.autoSync && <div className="w-2 h-2 bg-paper"></div>}
                                </div>
                                <input
                                    type="checkbox"
                                    className="hidden"
                                    checked={gmailSettings.autoSync}
                                    onChange={e => updateGmailSettings({ autoSync: e.target.checked })}
                                />
                                <span className="font-mono text-[10px] uppercase tracking-wider text-muted group-hover:text-ink">ENABLE AUTO SYNC DAEMON</span>
                            </label>

                            <div className="grid grid-cols-2 gap-sm">
                                <button
                                    className="btn btn-secondary text-[10px]"
                                    onClick={handleConnectGmail}
                                    disabled={gmailSyncing || gmailCleaning}
                                >
                                    <Mail size={14} />
                                    {gmailToken && isGmailTokenValid(gmailToken) ? 'RECONNECT' : 'AUTHORIZE_GMAIL'}
                                </button>
                                <button
                                    className="btn btn-primary text-[10px]"
                                    onClick={() => void runGmailSync(false)}
                                    disabled={!gmailToken || !isGmailTokenValid(gmailToken)}
                                >
                                    <RefreshCcw size={14} className={gmailSyncing ? 'animate-spin' : ''} />
                                    {gmailSyncing ? 'SYNCING...' : 'RUN MANUAL SYNC'}
                                </button>
                                <button
                                    className="btn btn-ghost text-[10px] text-danger hover:bg-danger/5"
                                    onClick={handleDisconnectGmail}
                                    disabled={!gmailToken}
                                >
                                    <Link2Off size={14} />
                                    TERMINATE SESSION
                                </button>
                                <button
                                    className="btn btn-ghost text-[10px] col-span-2 border-border-structural"
                                    onClick={() => setGmailCleanupConfirm(true)}
                                    disabled={gmailSyncing || gmailCleaning}
                                >
                                    <Trash2 size={14} />
                                    REMOVE DUPLICATE RECORDS
                                </button>
                            </div>
                            
                            <ActionFeedback label="Gmail feedback" result={gmailResult} pending={gmailSyncing || gmailCleaning ? 'Processing Gmail request…' : undefined} />
                        </div>
                    </div>
                </div>

                {/* Right Column: Export & Storage */}
                <div className="space-y-xl">
                    {/* Export Section */}
                    <div className="card">
                        <div className="card-header">
                            <h2 className="card-title">DATA EXPORT</h2>
                            <div className="text-[10px] font-mono text-muted">EXPORT MODULE</div>
                        </div>
                        <div className="space-y-sm">
                            <button
                                className="w-full flex items-center justify-between p-md border border-border-structural hover:border-text-ink hover:bg-concrete/30 transition-all group"
                                onClick={handleExportExcel}
                                disabled={exporting}
                            >
                                <div className="flex items-center gap-md">
                                    <FileSpreadsheet size={16} className="text-muted" />
                                    <span className="font-mono text-xs uppercase font-bold">EXPORT XLSX</span>
                                </div>
                                <Download size={14} className="opacity-0 group-hover:opacity-100" />
                            </button>
                            <input
                                ref={restoreInputRef}
                                type="file"
                                accept="application/json,.json"
                                className="sr-only"
                                aria-label="Restore backup JSON file"
                                onChange={event => {
                                    const file = event.target.files?.[0];
                                    if (file) void handleRestoreFile(file);
                                }}
                            />
                            <button
                                className="w-full flex items-center justify-between p-md border border-border-structural hover:border-text-ink hover:bg-concrete/30 transition-all group"
                                onClick={() => restoreInputRef.current?.click()}
                                disabled={restoring}
                            >
                                <div className="flex items-center gap-md">
                                    <Upload size={16} className="text-muted" />
                                    <span className="font-mono text-xs uppercase font-bold">RESTORE BACKUP JSON</span>
                                </div>
                                <RefreshCcw size={14} className="opacity-0 group-hover:opacity-100" />
                            </button>
                            <button
                                className="w-full flex items-center justify-between p-md border border-border-structural hover:border-text-ink hover:bg-concrete/30 transition-all group"
                                onClick={handleExportCSV}
                                disabled={exporting}
                            >
                                <div className="flex items-center gap-md">
                                    <FileSpreadsheet size={16} className="text-muted" />
                                    <span className="font-mono text-xs uppercase font-bold">EXPORT CSV</span>
                                </div>
                                <Download size={14} className="opacity-0 group-hover:opacity-100" />
                            </button>
                            <button
                                className="w-full flex items-center justify-between p-md border border-border-structural hover:border-text-ink hover:bg-concrete/30 transition-all group"
                                onClick={handleExportJSON}
                                disabled={exporting}
                            >
                                <div className="flex items-center gap-md">
                                    <FileJson size={16} className="text-muted" />
                                    <span className="font-mono text-xs uppercase font-bold">SYSTEM BACKUP JSON</span>
                                </div>
                                <Download size={14} className="opacity-0 group-hover:opacity-100" />
                            </button>
                            <ActionFeedback label="Export feedback" result={exportResult} pending={exporting ? 'Preparing download…' : undefined} />
                            <ActionFeedback label="Restore feedback" result={restoreResult} pending={restoring ? 'Restoring backup…' : undefined} />
                        </div>
                    </div>

                    {/* Automatic Backup Protocol - Industrial Style */}
                    <div className="card">
                        <div className="card-header">
                            <h2 className="card-title">AUTOMATIC BACKUP</h2>
                            <div className={`px-2 py-0.5 font-mono text-[9px] uppercase border ${fileHandle ? (permissionStatus === 'granted' ? 'border-success text-success bg-success/5' : 'border-warning text-warning bg-warning/5') : 'border-border-structural text-muted'}`}>
                                {fileHandle ? (permissionStatus === 'granted' ? 'STATUS: ACTIVE' : 'STATUS: PERMISSION_REQUIRED') : 'STATUS: INACTIVE'}
                            </div>
                        </div>
                        
                        <div className="space-y-lg">
                            <div className="flex items-start gap-lg p-md border border-border-structural bg-concrete/5">
                                <div className={`p-sm flex-shrink-0 ${fileHandle ? 'bg-concrete' : 'bg-concrete/30 text-muted'}`}>
                                    <HardDrive size={18} />
                                </div>
                                <div className="min-w-0 flex-1">
                                    <div className="font-mono text-[10px] font-bold uppercase tracking-wider mb-1">LOCAL FILE TARGET</div>
                                    <div className="font-mono text-[9px] text-muted truncate uppercase tracking-tight">
                                        {fileHandle ? `TARGET: ${fileHandle.name}` : 'TARGET: NOT CONFIGURED'}
                                    </div>
                                </div>
                            </div>

                            <ActionFeedback
                                label="Automatic backup feedback"
                                result={backupError ? { success: false, message: backupError } : backupResult}
                            />

                            <div className="grid gap-sm">
                                {!fileHandle ? (
                                    <button
                                        className="btn btn-primary w-full text-[10px] font-bold uppercase tracking-widest"
                                        onClick={handleConnectBackup}
                                    >
                                        <Database size={14} />
                                        SET UP BACKUP FILE
                                    </button>
                                ) : (
                                    <>
                                        {permissionStatus !== 'granted' && (
                                            <button
                                                className="btn btn-primary w-full text-[10px] font-bold uppercase tracking-widest bg-warning hover:bg-warning/80 border-none"
                                                onClick={handleBackupPermission}
                                            >
                                                <Shield size={14} />
                                                RESTORE ACCESS PERMISSION
                                            </button>
                                        )}
                                        <div className="grid grid-cols-2 gap-sm">
                                            <button
                                                className="btn btn-secondary text-[10px]"
                                                onClick={handleConnectBackup}
                                            >
                                                <RefreshCcw size={14} />
                                                CHANGE FILE
                                            </button>
                                            <button
                                                className="btn btn-ghost text-[10px] border-danger/30 text-danger hover:bg-danger/10"
                                                onClick={handleDisconnectBackup}
                                            >
                                                <Link2Off size={14} />
                                                DISCONNECT FILE
                                            </button>
                                        </div>
                                    </>
                                )}
                            </div>

                            <p className="font-mono text-[8px] text-muted uppercase leading-relaxed text-center">
                                This configuration enables periodic background sync to local filesystem. User activation required for session restoration.
                            </p>
                        </div>
                    </div>

                    {/* Storage Info */}
                    <div className="card">
                        <div className="card-header">
                            <h2 className="card-title">STORAGE & PROTOCOLS</h2>
                        </div>
                        <div className="space-y-lg">
                            <div className="flex items-start gap-lg">
                                <div className="p-sm bg-concrete flex-shrink-0">
                                    <Database size={18} />
                                </div>
                                <div>
                                    <div className="font-mono text-[10px] font-bold uppercase tracking-wider mb-1">LOCAL INDEXEDDB STORAGE</div>
                                    <div className="font-sans text-xs text-muted leading-relaxed uppercase">
                                        Core ledger: local IndexedDB. Gmail is contacted only after explicit authorization.
                                    </div>
                                </div>
                            </div>
                            <div className="h-px bg-border-structural" />
                            <div className="flex items-start gap-lg">
                                <div className="p-sm bg-success/10 text-success flex-shrink-0">
                                    <Shield size={18} />
                                </div>
                                <div>
                                    <div className="font-mono text-[10px] font-bold uppercase tracking-wider mb-1">SECURITY PROTOCOL</div>
                                    <div className="font-sans text-xs text-muted leading-relaxed uppercase">
                                        Offline-first architecture. No analytics telemetry; Gmail sync is opt-in.
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Danger Zone */}
                    <div className="card border-danger/30 bg-danger/[0.02]">
                        <div className="card-header border-danger/50 mb-xl">
                            <h2 className="card-title text-danger">SYSTEM RESET</h2>
                            <AlertTriangle size={32} className="text-muted mb-md text-muted/50" />
                        </div>
                        <div>
                            {showClearConfirm ? (
                                <div className="space-y-lg animate-in fade-in zoom-in-95 duration-200">
                                    <div className="font-mono text-[10px] text-danger font-bold uppercase tracking-widest text-center">
                                        !! WARNING: DATA_DESTRUCTION_PENDING !!
                                    </div>
                                    <p className="font-mono text-[9px] text-muted text-center uppercase">
                                        Irreversible action. This will clear all transaction records.
                                    </p>
                                    <div className="flex gap-md">
                                        <button
                                            className="btn bg-danger text-white border-none flex-1 font-bold text-[10px]"
                                            onClick={handleClearData}
                                            disabled={clearing}
                                        >
                                            {clearing ? 'EXECUTING...' : 'CONFIRM DESTRUCTION'}
                                        </button>
                                        <button
                                            className="btn btn-secondary flex-1 text-[10px]"
                                            onClick={() => setShowClearConfirm(false)}
                                        >
                                            CANCEL
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <button
                                    className="w-full flex items-center justify-between p-md border border-danger/30 text-danger bg-transparent hover:bg-danger/10 transition-colors group"
                                    onClick={() => setShowClearConfirm(true)}
                                >
                                    <div className="flex items-center gap-md">
                                        <Trash2 size={16} />
                                        <span className="font-mono text-xs uppercase font-bold">CLEAR ALL TRANSACTIONS</span>
                                    </div>
                                    <Shield size={14} className="opacity-0 group-hover:opacity-100" />
                                </button>
                            )}
                            <ActionFeedback label="Clear transactions feedback" result={clearResult} pending={clearing ? 'Removing transactions…' : undefined} />
                        </div>
                    </div>
                </div>
            </div>

            {/* Import Preview Modal */}
            {pendingImport && (
                <ImportPreviewModal
                    preview={pendingImport.preview}
                    existingTransactions={pendingImport.existingTransactions}
                    onConfirm={handleConfirmImport}
                    onCancel={() => setPendingImport(null)}
                    importing={importing}
                />
            )}
            <ConfirmDialog
                open={gmailCleanupConfirm}
                title="Remove likely Gmail duplicates?"
                description="SpendWise will delete records identified by its duplicate heuristic. Export a backup first if these records are important."
                confirmLabel="Remove duplicates"
                danger
                busy={gmailCleaning}
                onCancel={() => setGmailCleanupConfirm(false)}
                onConfirm={() => void handleCleanupGmailDuplicates()}
            />
            <ConfirmDialog
                open={pendingRestore !== null}
                title="Replace all SpendWise data?"
                description={pendingRestore ? `Restore ${pendingRestore.transactions.length} transactions and ${pendingRestore.categories.length} categories from the ${pendingRestore.version} backup. The current ledger will be replaced atomically.` : ''}
                confirmLabel="Restore backup"
                danger
                busy={restoring}
                onCancel={() => setPendingRestore(null)}
                onConfirm={() => void handleConfirmRestore()}
            />
        </div>
    );
});
