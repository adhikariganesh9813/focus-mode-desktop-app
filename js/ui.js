/* =========================================================================
   Focus Mode — UI shell interactions
   View tabs, theme toggle, duration presets, live "running" states.
   Purely presentational: the timer/stats logic lives in js/focus.js.
   ========================================================================= */
(function () {
    'use strict';

    const THEME_KEY = 'focus-theme';

    function ready(fn) {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', fn);
        } else {
            fn();
        }
    }

    /* ---------------------------------------------------------------- Theme */
    function currentTheme() {
        return document.documentElement.getAttribute('data-theme') || 'dark';
    }

    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        try { localStorage.setItem(THEME_KEY, theme); } catch (_) {}
        const icon = document.querySelector('#themeToggle i');
        if (icon) {
            icon.className = theme === 'dark' ? 'fas fa-moon' : 'fas fa-sun';
        }
    }

    function initTheme() {
        let stored = null;
        try { stored = localStorage.getItem(THEME_KEY); } catch (_) {}
        if (!stored) {
            const prefersLight = window.matchMedia &&
                window.matchMedia('(prefers-color-scheme: light)').matches;
            stored = prefersLight ? 'light' : 'dark';
        }
        applyTheme(stored);

        const toggle = document.getElementById('themeToggle');
        if (toggle) {
            toggle.addEventListener('click', () => {
                applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
            });
        }
    }

    /* ----------------------------------------------------------- View tabs */
    function initViewNav() {
        const nav = document.querySelector('.view-nav');
        if (!nav) return;
        const buttons = Array.from(nav.querySelectorAll('.view-nav-btn'));
        const pill = nav.querySelector('.view-nav-pill');
        const views = Array.from(document.querySelectorAll('.view'));

        function positionPill(btn) {
            if (!pill || !btn) return;
            pill.style.left = btn.offsetLeft + 'px';
            pill.style.width = btn.offsetWidth + 'px';
        }

        function activate(target) {
            buttons.forEach((btn) => {
                const isActive = btn.dataset.viewTarget === target;
                btn.classList.toggle('is-active', isActive);
                btn.setAttribute('aria-selected', String(isActive));
                if (isActive) positionPill(btn);
            });
            views.forEach((view) => {
                view.classList.toggle('is-active', view.dataset.view === target);
            });
        }

        buttons.forEach((btn) => {
            btn.addEventListener('click', () => activate(btn.dataset.viewTarget));
        });

        const initial = buttons.find((b) => b.classList.contains('is-active')) || buttons[0];
        if (initial) {
            // Wait a frame so fonts/layout settle before measuring the pill.
            requestAnimationFrame(() => positionPill(initial));
        }
        window.addEventListener('resize', () => {
            const active = buttons.find((b) => b.classList.contains('is-active'));
            positionPill(active);
        });
    }

    /* ------------------------------------------------------ Duration presets */
    function initPresets() {
        const chips = Array.from(document.querySelectorAll('.chip[data-preset-min]'));
        const hoursInput = document.getElementById('focusHours');
        const minutesInput = document.getElementById('focusMinutes');
        if (!chips.length || !hoursInput || !minutesInput) return;

        function fireInput(el) {
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }

        function syncActiveChip() {
            const totalMin = (parseInt(hoursInput.value, 10) || 0) * 60 +
                             (parseInt(minutesInput.value, 10) || 0);
            chips.forEach((chip) => {
                chip.classList.toggle('is-active', Number(chip.dataset.presetMin) === totalMin && totalMin > 0);
            });
        }

        chips.forEach((chip) => {
            chip.addEventListener('click', () => {
                if (document.body.classList.contains('is-running')) return;
                const total = Number(chip.dataset.presetMin) || 0;
                hoursInput.value = Math.floor(total / 60);
                minutesInput.value = total % 60;
                fireInput(hoursInput);
                fireInput(minutesInput);
                syncActiveChip();
            });
        });

        hoursInput.addEventListener('input', syncActiveChip);
        minutesInput.addEventListener('input', syncActiveChip);
    }

    /* -------------------------------------------------- Live running states */
    function initRunningStates() {
        const startBtn = document.getElementById('start');
        const statusEl = document.querySelector('.status');
        const ring = document.getElementById('timerRing');

        if (startBtn) {
            const syncRunning = () => {
                document.body.classList.toggle('is-running', startBtn.disabled);
            };
            new MutationObserver(syncRunning).observe(startBtn, {
                attributes: true,
                attributeFilter: ['disabled']
            });
            syncRunning();
        }

        if (statusEl && ring) {
            const syncPulse = () => {
                ring.classList.toggle('is-running', statusEl.textContent.trim() === 'Focus time!');
            };
            new MutationObserver(syncPulse).observe(statusEl, {
                childList: true,
                characterData: true,
                subtree: true
            });
            syncPulse();
        }
    }

    ready(() => {
        initTheme();
        initViewNav();
        initPresets();
        initRunningStates();
    });
})();
