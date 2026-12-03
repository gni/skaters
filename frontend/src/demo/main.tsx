import { createHashRouter } from 'react-router-dom';
import { createApplicationRoutes, mountApplication } from '@/app/bootstrap';
import { installChunkRecovery } from '@/shared/platform/chunkRecovery';
import { observeKeyboardViewport } from '@/shared/platform/browser/viewport';

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');

const stopChunkRecovery = installChunkRecovery();
const stopKeyboardViewportObserver = observeKeyboardViewport();
const router = createHashRouter(createApplicationRoutes());
mountApplication(root, router);

import.meta.hot?.dispose(stopChunkRecovery);
import.meta.hot?.dispose(stopKeyboardViewportObserver);
