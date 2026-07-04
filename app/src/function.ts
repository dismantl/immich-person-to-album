import { Link, Config } from './types'
import { addAssetsToAlbum, AssetVisibility, removeAssetFromAlbum, searchAssets } from '@immich/sdk'
import store from './store'
import path from 'path'

export class PersonToAlbum {
  config: Config

  constructor () {
    this.initConfig()
  }

  /**
   * Read the config.json file or parse the CONFIG env value to get the configuration
   */
  initConfig () {
    try {
      if (process.env.CONFIG) {
        // Attempt to parse docker-compose config string into JSON (if specified)
        this.config = JSON.parse(process.env.CONFIG)
      } else {
        const configJson = require(path.resolve('../data/config.json'))
        if (typeof configJson === 'object') this.config = configJson
      }
    } catch (e) {
      console.log(e)
      console.log('Unable to parse config file.')
    }
  }

  async processPerson (link: Link) {
    let nextPage: string | null = '1'
    let mostRecent 

    if (link.description) console.log(`=== ${link.description} ===`)
    console.log(`Adding person ${link.personId} to album ${link.albumId}`)

    let added = 0
    while (nextPage !== null) {
      console.log(` - Processing page ${nextPage}`)
      const res = await searchAssets({
        metadataSearchDto: {
          // I'm using `updated` here because this is documented to be the time when
          // the asset was updated in Immich, and nothing to do with the EXIF data.
          // https://immich.app/docs/api/get-asset-info
          // This may also be the case for `created`, but it doesn't specify that in the docs.
          updatedAfter: store.get(this.getUpdateKeyName(link)),
          page: parseInt(nextPage, 10), // why is `nextPage` a string and `page` a number? ¯\_(ツ)_/¯
          personIds: [link.personId],
          // Only auto-add timeline photos: a person album is typically shared, so
          // archived/hidden shots shouldn't leak into it. Pinning this is also required
          // since Immich v3 changed the omitted-`visibility` default to match all.
          visibility: AssetVisibility.Timeline
        }
      })
      // Track the most recent photo timestamp so we can update the store
      if (!mostRecent) mostRecent = res.assets.items[0].updatedAt

      await addAssetsToAlbum({
        id: link.queueAlbumId || link.albumId,
        bulkIdsDto: {
          ids: res.assets.items.map(x => x.id)
        }
      })
      added += res.assets.items.length
      nextPage = res.assets.nextPage
    }
    console.log(`Added ${added} new photos`)

    // Store the most recent asset update value so we can start processing only newer items next time.
    await store.set(this.getUpdateKeyName(link), mostRecent)

    // If queueing is enabled, move files age>queueDays from queue album to destination album
    if (link.queueDays && link.queueAlbumId) {
      const queueCutoff = new Date()
      queueCutoff.setDate(queueCutoff.getDate() - link.queueDays)
      console.log(`Moving photos older than ${queueCutoff.toISOString().split('T')[0]} from queue to destination album`)

      nextPage = '1'
      let movedCount = 0

      while (nextPage !== null) {
        console.log(` - Processing page ${nextPage}`)
        const res = await searchAssets({
          metadataSearchDto: {
            createdBefore: queueCutoff.toISOString(),
            page: parseInt(nextPage, 10),
            albumIds: [link.queueAlbumId],
            visibility: AssetVisibility.Timeline // timeline-only, consistent with the person search above
          }
        })

        if (res.assets.items.length === 0) {
          console.log('No more photos to move.')
          break
        }

        await addAssetsToAlbum({
          id: link.albumId,
          bulkIdsDto: {
            ids: res.assets.items.map(x => x.id)
          }
        })
        await removeAssetFromAlbum({
          id: link.queueAlbumId,
          bulkIdsDto: {
            ids: res.assets.items.map(x => x.id)
          }
        })
        movedCount += res.assets.items.length
        nextPage = res.assets.nextPage
      }
      console.log(`Moved ${movedCount} photos from queue to destination album.`)
      console.log()
    }
  }

  /**
   * Get the correctly formatted key name for most-recent updated value in the store
   */
  getUpdateKeyName (link: Link) {
    return [link.apiKeyShort, link.personId, link.albumId].join(':')
  }
}
