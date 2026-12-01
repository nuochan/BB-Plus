import '../style.css';
import './style.css';
import { api, ConsentGranted, SuccessStatus } from '../../constants';

const accept = document.getElementById('accept');
const refuse = document.getElementById('refuse');

accept?.addEventListener('click', async () => {
    try {
        const response = await api.runtime.sendMessage({ action: ConsentGranted });
        if (response?.status !== SuccessStatus) throw new Error('consent was not saved');
        window.close();
    } catch {
        window.alert('BB-Plus could not save consent. Please try again.');
    }
});

refuse?.addEventListener('click', () => {
    api.management.uninstallSelf();
})