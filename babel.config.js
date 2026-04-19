module.exports = function(api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      'transform-remove-console', 
      '@babel/plugin-proposal-export-namespace-from',
      'react-native-worklets/plugin'
    ],
    overrides: [{
      test: './src',
      plugins: ['./scripts/wm-babel.transform.plugin.js']
    }]
  };
};
