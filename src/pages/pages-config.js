import { register } from 'react-native-bundle-splitter';

const components = {
  Login: {
    type: register({ loader: () => import('./Login/Login.component') }),
    name: 'LoginComponent',
  },
  Main: {
    type: register({ loader: () => import('./Main/Main.component') }),
    name: 'MainComponent',
  },
};

const configs = [
  { name: 'Login', type: 'PAGE', params: [] },
  { name: 'Main', type: 'PAGE', params: [] },
];

configs.forEach(p => {
  const component = components[p.name];
  p.component = component.type;
  p.componentName = component.name;
});

export default configs;
