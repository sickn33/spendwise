import { useState, useEffect, useCallback, useRef } from 'react';
import { getFileHandle, saveFileHandle, deleteFileHandle } from '../db/database';
import { serializeBackup } from '../services/backup';

const BACKUP_DEBOUNCE_MS = 500;

interface PendingBackup {
    handle: FileSystemFileHandle;
    getSnapshot: () => Promise<unknown>;
    settle: Array<() => void>;
}

export function useLocalBackup() {
    const [fileHandle, setFileHandle] = useState<FileSystemFileHandle | null>(null);
    const [permissionStatus, setPermissionStatus] = useState<PermissionState>('prompt');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const activeHandle = useRef<FileSystemFileHandle | null>(null);
    const pendingBackup = useRef<PendingBackup | null>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const writing = useRef(false);

    useEffect(() => {
        activeHandle.current = permissionStatus === 'granted' ? fileHandle : null;
        return () => {
            activeHandle.current = null;
            clearTimeout(timer.current);
            timer.current = undefined;
            pendingBackup.current?.settle.forEach(resolve => resolve());
            pendingBackup.current = null;
        };
    }, [fileHandle, permissionStatus]);

    // Load handle on mount
    useEffect(() => {
        async function loadHandle() {
            try {
                const handle = await getFileHandle();
                if (handle) {
                    setFileHandle(handle);
                    // Check initial permission
                    const status = await handle.queryPermission({ mode: 'readwrite' });
                    setPermissionStatus(status);
                }
            } catch (err) {
                console.error('Error loading backup handle:', err);
                setError('Failed to load backup configuration');
            } finally {
                setLoading(false);
            }
        }
        loadHandle();
    }, []);

    const connectBackup = useCallback(async () => {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: `spendwise_backup_${new Date().toISOString().split('T')[0]}.json`,
                types: [{
                    description: 'JSON Backup File',
                    accept: { 'application/json': ['.json'] },
                }],
            });
            await saveFileHandle(handle);
            setFileHandle(handle);
            setPermissionStatus('granted');
            setError(null);
            return handle;
        } catch (err) {
            if ((err as Error).name === 'AbortError') return null;
            console.error('Error connecting backup:', err);
            setError('Could not connect to the selected file');
            throw err;
        }
    }, []);

    const disconnectBackup = useCallback(async () => {
        await deleteFileHandle();
        setFileHandle(null);
        setPermissionStatus('prompt');
        setError(null);
    }, []);

    const requestPermission = useCallback(async () => {
        if (!fileHandle) return false;
        try {
            const status = await fileHandle.requestPermission({ mode: 'readwrite' });
            setPermissionStatus(status);
            return status === 'granted';
        } catch (err) {
            console.error('Error requesting permission:', err);
            setError('Permission request failed');
            return false;
        }
    }, [fileHandle]);

    const flushBackup = useCallback(async () => {
        if (writing.current) return;
        writing.current = true;
        try {
            while (pendingBackup.current && timer.current === undefined) {
                const { handle, getSnapshot, settle } = pendingBackup.current;
                pendingBackup.current = null;
                try {
                    if (handle !== activeHandle.current) continue;
                    const snapshot = await getSnapshot();
                    if (handle !== activeHandle.current) continue;
                    const json = serializeBackup(snapshot);
                    const writable = await handle.createWritable();
                    try {
                        await writable.write(json);
                        await writable.close();
                    } catch (err) {
                        await writable.abort().catch(() => undefined);
                        throw err;
                    }
                    if (handle === activeHandle.current) setError(null);
                } catch (err) {
                    console.error('Error saving to backup:', err);
                    if (handle === activeHandle.current) {
                        if ((err as Error).name === 'NotAllowedError') {
                            activeHandle.current = null;
                            setPermissionStatus('prompt');
                        }
                        setError('Failed to save data to local backup');
                    }
                } finally {
                    settle.forEach(resolve => resolve());
                }
            }
        } finally {
            writing.current = false;
        }
    }, []);

    const saveToBackup = useCallback(async (getSnapshot: () => Promise<unknown>) => {
        if (!fileHandle || fileHandle !== activeHandle.current) return;

        await new Promise<void>(resolve => {
            const settle = pendingBackup.current?.settle ?? [];
            settle.push(resolve);
            pendingBackup.current = { handle: fileHandle, getSnapshot, settle };
            clearTimeout(timer.current);
            timer.current = setTimeout(() => {
                timer.current = undefined;
                void flushBackup();
            }, BACKUP_DEBOUNCE_MS);
        });
    }, [fileHandle, flushBackup]);

    return {
        fileHandle,
        permissionStatus,
        loading,
        error,
        connectBackup,
        disconnectBackup,
        requestPermission,
        saveToBackup
    };
}
