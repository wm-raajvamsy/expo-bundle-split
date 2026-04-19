const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

module.exports = (async () => {
    try {
        const projectRoot = __dirname;
        const config = getDefaultConfig(projectRoot);
        config.watchFolders = [projectRoot];
        config.resolver.nodeModulesPaths = [
            path.resolve(projectRoot, 'node_modules')
        ];
        config.resolver.extraNodeModules = {
            '@wavemaker/wmx-component': path.join(projectRoot, 'wmx-components', 'src')
        };
        config.resolver.watchFolders = [
             path.join(projectRoot, 'wmx-components')
        ];
        config.transformer = {
            ...config.transformer,
            minifierPath: 'metro-minify-terser',
            minifierConfig: {
                compress:{
                    drop_debugger: false
                }
            },
            babelTransformerPath: require.resolve('react-native-svg-transformer'),
            getTransformOptions: async () => ({
                transform: {
                    experimentalImportSupport: false,
                    inlineRequires: false
                }
            })
        }
        return config;
    }
    catch (e) {
        console.log('error in metro config file');
    }
})();