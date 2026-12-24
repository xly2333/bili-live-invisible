import { defineComponentMetadata } from '@/components/define'
import { liveUrls } from '@/core/utils/urls'
import {
  installBiliLiveInvisible,
  reloadBiliLiveInvisible,
  uninstallBiliLiveInvisible,
} from './interceptor'

export const component = defineComponentMetadata({
  name: 'biliLiveInvisible',
  displayName: '直播隐身观看',
  tags: [componentsTags.live],
  urlInclude: liveUrls,
  author: [{ name: 'xly2333', link: 'https://github.com/xly2333' }],
  entry: installBiliLiveInvisible,
  reload: reloadBiliLiveInvisible,
  unload: uninstallBiliLiveInvisible,
})
