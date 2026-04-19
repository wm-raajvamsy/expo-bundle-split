const Metro = require('metro');
const path = require('path');

Metro.loadConfig().then(async config => {
  //Build Vendor Bundle
  Metro.runBuild(config, {
    entry: path.resolve('/Users/raajr_500278/Downloads/repo_9Feb-native-mobile_0.0.1/index.js'),
    dev: false,
    minify: true,
    platform: 'web',
    bundleOut: './dist/vendor.bundle.js',
  });
});
