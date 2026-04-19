import BASE_THEME from '@wavemaker/app-rn-runtime/styles/theme';

const AUTO_LAYOUT_OVERRIDES = {
    'app-label': {
        root: {
            alignSelf: 'auto'
        }
    },
    'app-container': {
        root: {
            overflow: 'hidden'
        }
    },
    'app-composite': {
        root: {
            width: '100%'
        }
    },
    'app-wizard': {
        root: {
            width: '100%'
        }
    },
    'app-panel': {
        root: {
            width: '100%'
        }
    },
    'app-carousel': {
        root: {
            width: '100%'
        }
    },
    'app-search': {
        rootWrapper: {
            width: '100%'
        }
    },
    'app-form': {
        root: {
            width: '100%',
        }
    },
    'app-area-chart': {
        root: {
            width: '100%',
        }
    },
    'app-bar-chart': {
        root: {
            width: '100%'
        }
    },
    'app-column-chart': {
        root: {
            width: '100%'
        }
    },
    'app-donut-chart': {
        root: {
            width: '100%'
        }
    },
    'app-pie-chart': {
        root: {
            width: '100%'
        }
    },
    'app-stack-chart': {
        root: {
            width: '100%'
        }
    },
    'app-progress-bar': {
        root: {
            width: '100%'
        }
    },


};
export const applyAutoLayoutPatch = (theme) => {
    const overrideTheme = BASE_THEME.$new('auto-layout-patch', AUTO_LAYOUT_OVERRIDES);
    let target = theme;
    while (target.parent.name !== 'default' && target.parent.name !== 'auto-layout-patch') {
        target = target.parent;
    }

    target.parent = overrideTheme;
};