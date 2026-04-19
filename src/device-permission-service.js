const rejectionMsgMap = new Map();

export class PermissionService {
  requestPermissions = type => {
    let query;
    if (!query) {
      return Promise.reject('no supported permission type.');
    }
    return query.then(
      response => {
        if (Array.isArray(response)) {
          const isRejected = response.find(o => o.status !== 'granted');
          if (isRejected) {
            return Promise.reject(rejectionMsgMap.get(type));
          }
        } else if (response && response.status !== 'granted') {
          return Promise.reject(rejectionMsgMap.get(type));
        }
        return Promise.resolve();
      },
      error => {
        console.log('permission is not enabled ', error);
        return Promise.reject();
      }
    );
  };
}

export const permissionService = new PermissionService();
