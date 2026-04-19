const fs = require('fs');

async function readAndReplaceFileContent(path, writeFn) {
    const content = fs.readFileSync(path, 'utf-8');
    return Promise.resolve().then(() => {    
        return writeFn && writeFn(content);
    }).then((modifiedContent) => {
        if (modifiedContent !== undefined && modifiedContent !== null) {
            fs.writeFileSync(path, modifiedContent);
            return modifiedContent;
        }
        return content;
    });
}

async function patchTouchableRipple(){
    const path = `${__dirname}/../node_modules/react-native-paper/src/core/PaperProvider.tsx`;
    const updateProps = (content) => {
        if (content.includes("const getTheme = () => {")) {
            content = content.replace(`const getTheme = () => {`, `const themeValue = React.useMemo(() => {`);
            content = content.replace(/\};\n\n.*const.* props;/g,`}, [props.theme, colorScheme, reduceMotionEnabled]);\n  const { children, settings } = props;`);
            content = content.replace(`const { children, settings } = props;`,`const { children, settings } = props;\n
                const settingsValue = React.useMemo(() => ({
                    icon: MaterialCommunityIcon,
                    rippleEffectEnabled: true,
                    ...settings
                }), [settings]);\n`);
            content = content.replace(/value=\s*\{\{[\s\S]*\}\}/g, `value={settingsValue}`);
            content = content.replace(`theme={getTheme()}`, `theme={themeValue}`);
        }
        return content;
    }
    await readAndReplaceFileContent(path, updateProps);
    console.log('Patched TouchableRipple')
}

function patch() {
    patchTouchableRipple()
}

patch();